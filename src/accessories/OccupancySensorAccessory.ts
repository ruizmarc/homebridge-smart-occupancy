import { type CharacteristicValue, type PlatformAccessory, type Service } from 'homebridge';
import { filter, map, Observable, Subject, take, takeUntil, timer } from 'rxjs';

import type { SmartOccupancyHomebridgePlatform } from '../platform.js';
import { OccupancySensorConfig, SwitchType } from '../types/configs.js';
import { SwitchAccessory } from './switches/SwitchAccessory.js';
import { StorageLayer } from '../utils/StorageLayer.js';
import { SwitchFactory } from './switches/SwitchFactory.js';
import { VersionGetter } from '../utils/VersionGetter.js';
import { createContextLogger, type ContextLogger } from '../utils/ContextLogger.js';

interface OccupancySensorState {
  occupied: boolean;
  nextDelaySeconds: number;
  triggeredBySwitchIdentifier?: string;
  triggeredBySwitchType?: SwitchType;
  lastTriggeredAt?: string; // ISO date string,
  lastUnoccupiedAt?: string; // ISO date string,
}

export class OccupancySensorAccessory {
  private occupancySensorService!: Service;

  public occupancySensorState: OccupancySensorState;

  public switches: Map<string, SwitchAccessory> = new Map();

  private log: ContextLogger;
  private versionGetter: VersionGetter;

  private occupancyStatusSubject = new Subject<boolean>();
  public occupancyStatus$ = this.occupancyStatusSubject.asObservable();

  private timerStartedSubject = new Subject<boolean>();
  public timerStarted$ = this.timerStartedSubject.asObservable();

  private timerFinishedSubject = new Subject<boolean>();
  public timerFinished$ = this.timerFinishedSubject.asObservable();

  private timerCancelledSubject = new Subject<boolean>();
  public timerCancelled$ = this.timerCancelledSubject.asObservable();

  private timerToUnoccupy$?: Observable<0>;

  constructor(
    private readonly platform: SmartOccupancyHomebridgePlatform,
    private readonly occupancySensorConfig: OccupancySensorConfig,
    public readonly occupancySensorAccessory: PlatformAccessory,
    private readonly storage?: StorageLayer,
  ) {
    this.log = createContextLogger(platform.log, { sensor: occupancySensorConfig.name });
    this.versionGetter = VersionGetter.getInstance(platform.log);

    this.occupancySensorState = {
      occupied: false,
      nextDelaySeconds: occupancySensorConfig.progressiveDelay ? occupancySensorConfig.progressionStart : occupancySensorConfig.stayOccupiedDelay,
      lastTriggeredAt: undefined,
      lastUnoccupiedAt: undefined,
      triggeredBySwitchIdentifier: undefined,
      triggeredBySwitchType: undefined,
    };

    this.initAccessoryInformation();
    this.initSwitches();

    this.initSensorState()
      .then(() => {
        this.initSwitchesState().catch((error) => {
          this.log.error('Failed to initialize switch states:', error);
        });
      })
      .catch((error) => {
        this.log.error('Failed to initialize occupancy status:', error);
      });

    this.subscribeToOccupancyStatusChanges();
  }

  private initAccessoryInformation() {
    this.occupancySensorAccessory.getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'SmartOccupancy')
      .setCharacteristic(this.platform.Characteristic.Model, 'Occupancy Sensor')
      .setCharacteristic(this.platform.Characteristic.SerialNumber, this.occupancySensorConfig.identifier)
      .setCharacteristic(this.platform.Characteristic.FirmwareRevision, this.versionGetter.getVersion())
      .setCharacteristic(this.platform.Characteristic.ConfiguredName, this.occupancySensorConfig.name);

    this.occupancySensorService = this.occupancySensorAccessory.getService(this.platform.Service.OccupancySensor)
      ?? this.occupancySensorAccessory.addService(this.platform.Service.OccupancySensor);

    this.occupancySensorService.setCharacteristic(this.platform.Characteristic.Name, this.occupancySensorAccessory.displayName);

    this.occupancySensorService.getCharacteristic(this.platform.Characteristic.OccupancyDetected)
      .onSet(this.handleSetOccupancy.bind(this))
      .onGet(this.handleGetOccupancy.bind(this));
  }

  private initSwitches() {
    for (const switchConfig of (this.occupancySensorConfig.switches ?? [])) {
      const switchAccessory = SwitchFactory.createSwitch(
        this.platform,
        this,
        switchConfig,
        this.occupancySensorConfig,
        this.platform.log,
        this.storage,
      );
      this.switches.set(switchAccessory.switchIdentifier, switchAccessory);
    }
    const currentSwitchIdentifiersSet = new Set(Array.from(this.switches.values())
      .map((switchAccessory) => switchAccessory.switchIdentifier));

    const currentRegisteredSwitchServicesMap = new Map<string, Service>();
    const allSwitchTypesSet = new Set(Object.keys(SwitchType));
    const registeredSwitchServicesIdentifiersSet = new Set(
      this.occupancySensorAccessory.services
        .filter((service) => {
          return service.characteristics.some(characteristic => characteristic.displayName === 'Model'
            && characteristic.value
            && allSwitchTypesSet.has(characteristic.value?.toString()),
          );
        })
        .map(switchService => {
          const switchIdentifier = switchService.characteristics.find(characteristic => characteristic.displayName === 'Serial Number')?.value?.toString();
          if (!switchIdentifier) {
            this.log.warn(`Switch service with UUID ${switchService.UUID} does not have a Serial Number characteristic, skipping.`);
            return '';
          }
          currentRegisteredSwitchServicesMap.set(switchIdentifier, switchService);
          return switchIdentifier;
        }));

    for (const registeredSwitchService of registeredSwitchServicesIdentifiersSet) {
      if (!currentSwitchIdentifiersSet.has(registeredSwitchService)) {
        this.log.warn(`Removing stale switch service "${registeredSwitchService}".`);
        const serviceToRemove = currentRegisteredSwitchServicesMap.get(registeredSwitchService);
        if (!serviceToRemove) {
          continue;
        }
        this.occupancySensorAccessory.removeService(serviceToRemove);
        if (this.occupancySensorConfig.persistStatusAcrossReboots && this.storage) {
          this.storage.removeItem(registeredSwitchService).catch((error) => {
            this.log.error(`Failed to remove persisted state for switch "${registeredSwitchService}":`, error);
          });
        }
      }
    }
  }

  private async initSensorState() {
    if (this.occupancySensorConfig.persistStatusAcrossReboots && this.storage) {
      const persistedState = await this.storage.getItem<OccupancySensorState>(this.occupancySensorAccessory.UUID);
      if (!persistedState) {
        this.log.warn('No persisted occupancy state found; initializing OFF.');
        this.setOccupancyStatus(false);
        return;
      }
      this.occupancySensorState = persistedState;
      this.occupancySensorService.updateCharacteristic(this.platform.Characteristic.OccupancyDetected, this.getOccupancyStatusCharacteristicValue());
      this.log.info(`Restored occupancy state: ${this.occupancySensorState.occupied ? 'ON' : 'OFF'}.`);
      return;
    }
    if (this.occupancySensorConfig.alwaysBootAsOccupied) {
      this.log.info('Initializing occupancy as ON.');
      this.setOccupancyStatus(true);
      return;
    }
  }

  private async initSwitchesState() {
    for (const switchAccessory of this.switches.values()) {
      await switchAccessory.initSwitchState();
    }
  }

  async handleSetOccupancy(value: CharacteristicValue) {
    this.log.debug('Triggered SET Occupancy:', value);
    this.setOccupancyStatus(Boolean(value), undefined, { updateAccessoryService: false });
  }

  async handleGetOccupancy(): Promise<CharacteristicValue> {
    this.log.debug('Triggered GET Occupancy');
    return this.getOccupancyStatusCharacteristicValue();
  }

  private getOccupancyStatusCharacteristicValue(): number {
    if (this.occupancySensorState.occupied) {
      return this.platform.Characteristic.OccupancyDetected.OCCUPANCY_DETECTED;
    } else {
      return this.platform.Characteristic.OccupancyDetected.OCCUPANCY_NOT_DETECTED;
    }
  }

  public setOccupancyStatus(
    occupied: boolean,
    triggeredBy: { switchType: SwitchType; switchIdentifier: string } | null = null,
    options: { updateAccessoryService?: boolean } = { updateAccessoryService: true },
  ) {
    const wasOccupied = this.occupancySensorState.occupied;
    if (wasOccupied !== occupied) {
      const source = triggeredBy ? `switch "${triggeredBy.switchIdentifier}"` : 'internal action';
      this.log.info(`Occupancy changed ${wasOccupied ? 'ON' : 'OFF'} → ${occupied ? 'ON' : 'OFF'} (source: ${source}).`);
    } else {
      this.log.debug(`Occupancy remains ${occupied ? 'ON' : 'OFF'}.`);
    }
    if (occupied && !this.occupancySensorState.occupied) {
      this.updateNextDelayToUse();
    }
    this.occupancySensorState.occupied = occupied;
    if (this.occupancySensorState.occupied) {
      this.occupancySensorState.triggeredBySwitchType = triggeredBy?.switchType;
      this.occupancySensorState.triggeredBySwitchIdentifier = triggeredBy?.switchIdentifier;
      this.occupancySensorState.lastTriggeredAt = new Date().toISOString();
    } else {
      if (wasOccupied) {
        this.occupancySensorState.lastUnoccupiedAt = new Date().toISOString();
      }
      this.occupancySensorState.triggeredBySwitchType = undefined;
      this.occupancySensorState.triggeredBySwitchIdentifier = undefined;
    }
    if (this.occupancySensorConfig.persistStatusAcrossReboots && this.storage) {
      this.storage.setItem(this.occupancySensorAccessory.UUID, this.occupancySensorState).catch((error) => {
        this.log.error('Failed to persist occupancy state:', error);
      });
    }
    if (options.updateAccessoryService) {
      this.occupancySensorService.updateCharacteristic(this.platform.Characteristic.OccupancyDetected, this.getOccupancyStatusCharacteristicValue());
    }
    this.occupancyStatusSubject.next(occupied);
  }

  public startUnoccupyTimer() {
    this.cancelCurrentUnoccupancyTimer();
    this.log.info(`Starting unoccupy timer (${this.occupancySensorState.nextDelaySeconds}s).`);
    this.timerToUnoccupy$ = timer(this.occupancySensorState.nextDelaySeconds * 1000);
    this.timerToUnoccupy$.pipe(
      takeUntil(this.timerCancelledSubject),
    )
      .subscribe(() => {
        this.timerToUnoccupy$ = undefined;
        this.log.info('Unoccupy timer finished; setting occupancy OFF.');
        this.setOccupancyStatus(false, undefined, { updateAccessoryService: true });
        this.timerFinishedSubject.next(true);
      });
    this.timerStartedSubject.next(true);
  }

  public cancelCurrentUnoccupancyTimer() {
    if (this.timerToUnoccupy$) {
      this.log.info('Cancelling unoccupy timer.');
      this.timerCancelledSubject.next(true);
      this.timerToUnoccupy$ = undefined;
    } else {
      this.log.debug('No current unoccupy timer to cancel');
    }
  }

  public updateStatusWithNewTriggerInfo(switchIdentifier: string, switchType: SwitchType) {
    this.updateNextDelayToUse();
    this.occupancySensorState.triggeredBySwitchIdentifier = switchIdentifier;
    this.occupancySensorState.triggeredBySwitchType = switchType;
    this.occupancySensorState.lastTriggeredAt = new Date().toISOString();
    if (this.occupancySensorConfig.persistStatusAcrossReboots && this.storage) {
      this.storage.setItem(this.occupancySensorAccessory.UUID, this.occupancySensorState).catch((error) => {
        this.log.error('Failed to persist occupancy state:', error);
      });
    }
  }

  public updateNextDelayToUse() {
    if (!this.occupancySensorConfig.progressiveDelay) {
      return;
    }
    const firstActivationInLongTime = !this.timerToUnoccupy$ && !this.isLastActivationInsideProgressiveDelay() && !this.occupancySensorState.occupied;
    if (firstActivationInLongTime) {
      this.occupancySensorState.nextDelaySeconds = this.occupancySensorConfig.progressiveDelay
        ? this.occupancySensorConfig.progressionStart
        : this.occupancySensorConfig.stayOccupiedDelay;
      this.log.debug(`No previous active timer, resetting next delay to ${this.occupancySensorState.nextDelaySeconds} seconds`);
      return;
    }
    if (this.occupancySensorState.nextDelaySeconds >= this.occupancySensorConfig.stayOccupiedDelay) {
      this.log.debug('Next delay has reached the maximum configured delay, not increasing further');
      return;
    }
    this.occupancySensorState.nextDelaySeconds += this.occupancySensorConfig.progressionStep;
    if (this.occupancySensorState.nextDelaySeconds > this.occupancySensorConfig.stayOccupiedDelay) {
      this.occupancySensorState.nextDelaySeconds = this.occupancySensorConfig.stayOccupiedDelay;
    }
    this.log.debug(`Updated next delay to: ${this.occupancySensorState.nextDelaySeconds} seconds`);
  }

  private isLastActivationInsideProgressiveDelay(): boolean {
    if (!this.occupancySensorState.lastTriggeredAt) {
      return false;
    }
    const lastTriggeredTime = new Date(this.occupancySensorState.lastTriggeredAt).getTime();
    const currentTime = Date.now();
    const timeSinceLastTrigger = (currentTime - lastTriggeredTime) / 1000;
    return timeSinceLastTrigger < (this.occupancySensorState.nextDelaySeconds + this.occupancySensorConfig.progressionStep);
  }

  private subscribeToOccupancyStatusChanges() {
    if (!this.occupancySensorConfig.stayOccupiedTimeout) {
      return;
    }
    this.occupancyStatus$.subscribe((occupied) => {
      if (!occupied) {
        return;
      }
      this.log.debug(`Starting maximum occupied timeout (${this.occupancySensorConfig.stayOccupiedTimeout}s).`);
      timer(this.occupancySensorConfig.stayOccupiedTimeout * 1000).pipe(
        takeUntil(
          this.occupancyStatus$.pipe(
            filter((occupied) => !occupied),
            take(1),
            map((cancelledEvent) => {
              this.log.debug('Timer for stay occupied timeout cancelled');
              return cancelledEvent;
            }),
          ),
        ),
      ).subscribe(() => {
        this.log.info('Maximum occupied timeout reached; setting occupancy OFF.');
        this.cancelCurrentUnoccupancyTimer();
        for (const switchAccessory of this.switches.values()) {
          if (switchAccessory.switchState.isOn) {
            this.log.debug(`Turning off switch ${switchAccessory.switchIdentifier} as part of stay occupied timeout.`);
            switchAccessory.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false });
          }
        }
        this.setOccupancyStatus(false, undefined, { updateAccessoryService: true });
      });
    });
  }

}
