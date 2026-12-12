import type { CharacteristicValue, Logging, Service } from 'homebridge';

import type { SmartOccupancyHomebridgePlatform } from '../../platform.js';
import { OccupancySensorConfig, SwitchConfig, SwitchType } from '../../types/configs.js';
import { OccupancySensorAccessory } from './../OccupancySensorAccessory.js';
import { StorageLayer } from '../../utils/StorageLayer.js';
import { VersionGetter } from '../../utils/VersionGetter.js';
import { createContextLogger, type ContextLogger } from '../../utils/ContextLogger.js';

interface SwitchState {
  isOn: boolean;
}

interface SetSwitchStatusOptions {
  updateCharacteristic?: boolean;
  triggerSwitchActions?: boolean;
}

export abstract class SwitchAccessory<CONFIG extends SwitchConfig = SwitchConfig> {

  public switchService: Service;

  public switchState: SwitchState = {
    isOn: false,
  };

  public switchType: SwitchType;

  public readonly switchIdentifier: string;

  protected readonly MANUAL_STATUS_CHANGE_TIMEOUT = 1000; // 1 second
  private versionGetter: VersionGetter;

  constructor(
    protected readonly platform: SmartOccupancyHomebridgePlatform,
    protected readonly occupancySensorAccessory: OccupancySensorAccessory,
    protected readonly switchConfig: CONFIG,
    protected readonly sensorConfig: OccupancySensorConfig,
    log: Logging,
    protected readonly storage?: StorageLayer,
  ) {

    this.log = createContextLogger(log, {
      sensor: sensorConfig.name,
      switchType: switchConfig.type,
      switchName: switchConfig.name,
    });

    this.switchType = switchConfig.type;
    this.switchIdentifier = switchConfig.identifier ?? `${this.switchType}.${switchConfig.name}`;
    this.versionGetter = VersionGetter.getInstance(log);

    this.switchService = this.occupancySensorAccessory.occupancySensorAccessory.getService(this.switchIdentifier)
      ?? this.occupancySensorAccessory.occupancySensorAccessory.addService(this.platform.Service.Switch, switchConfig.name, this.switchIdentifier);

    this.switchService.setCharacteristic(this.platform.Characteristic.ConfiguredName, switchConfig.name)
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'SmartOccupancy')
      .setCharacteristic(this.platform.Characteristic.Model, this.switchType)
      .setCharacteristic(this.platform.Characteristic.SerialNumber, this.switchIdentifier)
      .setCharacteristic(this.platform.Characteristic.FirmwareRevision, this.versionGetter.getVersion());

    this.switchService.getCharacteristic(this.platform.Characteristic.On)
      .onGet(this.handleOnGet.bind(this))
      .onSet(this.handleOnSet.bind(this));
  }

  protected readonly log: ContextLogger;

  public async initSwitchState() {
    if (!this.sensorConfig.persistStatusAcrossReboots || !this.storage) {
      this.switchService.updateCharacteristic(this.platform.Characteristic.On, this.getStatusCharacteristic());
      this.log.debug('Initialized without persisted state.');
      return;
    }
    const persistedState = await this.storage.getItem<SwitchState>(this.switchIdentifier);
    if (!persistedState) {
      this.log.warn('No persisted state found; initializing OFF.');
      this.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false });
      return;
    }
    this.log.info('Initialized with persisted state:', persistedState);
    if (this.occupancySensorAccessory.occupancySensorState.occupied
      && this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchType === this.switchType
      && this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchIdentifier === this.switchIdentifier) {
      if (this.switchType === SwitchType.TRIGGER_OCCUPANCY_SWITCH || this.switchType === SwitchType.TRIGGER_STAY_ON_SWITCH) {
        this.setStatus(true, { updateCharacteristic: true, triggerSwitchActions: true });
      } else {
        this.setStatus(persistedState.isOn, { updateCharacteristic: true, triggerSwitchActions: true });
      }
      return;
    }
    this.setStatus(persistedState.isOn, { updateCharacteristic: true, triggerSwitchActions: false });
    return;
  }

  handleOnGet(): CharacteristicValue {
    this.log.debug('Received GET On.');
    return this.getStatusCharacteristic();
  }

  handleOnSet(value: CharacteristicValue) {
    this.log.debug(`Received SET On: ${this.switchState.isOn ? 'ON' : 'OFF'} → ${value ? 'ON' : 'OFF'}.`);
    this.setStatus(Boolean(value), { updateCharacteristic: false, triggerSwitchActions: true });
  }

  protected getStatusCharacteristic(): number {
    return Number(this.switchState.isOn);
  }

  public setStatus(status: boolean, options: SetSwitchStatusOptions = { updateCharacteristic: true, triggerSwitchActions: true }) {
    this.log.debug(`Setting state ${this.switchState.isOn ? 'ON' : 'OFF'} → ${status ? 'ON' : 'OFF'}.`);
    if (this.switchState.isOn === status) {
      this.log.debug(`State is already ${status ? 'ON' : 'OFF'}; no action taken.`);
      return;
    }
    this.switchState.isOn = status;
    if (this.sensorConfig.persistStatusAcrossReboots && this.storage) {
      this.storage.setItem(this.switchIdentifier, this.switchState).catch((error) => {
        this.log.error('Failed to persist switch state:', error);
      });
    }
    if (options.updateCharacteristic) {
      this.switchService.updateCharacteristic(this.platform.Characteristic.On, this.getStatusCharacteristic());
    }
    if (options.triggerSwitchActions) {
      if (status) {
        this.triggerSwitchOnActions();
      } else {
        this.triggerSwitchOffActions();
      }
    }
  }

  protected abstract triggerSwitchOnActions(): void;

  protected abstract triggerSwitchOffActions(): void;

  protected shouldCancelTimer(): boolean {
    const cancelableTimerSwitchTypes: SwitchType[] = [
      SwitchType.OCCUPANCY_SWITCH,
      SwitchType.TRIGGER_OCCUPANCY_SWITCH,
      SwitchType.STAY_ON_SWITCH,
      SwitchType.TRIGGER_STAY_ON_SWITCH,
      SwitchType.TRIGGER_SHUTOFF_SWITCH,
    ];
    return this.occupancySensorAccessory.occupancySensorState.occupied
      && this.switchState.isOn
      && (!!this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchType
        && cancelableTimerSwitchTypes.includes(this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchType!));
  }

  protected occupancyMightChange(): boolean {
    if (this.occupancySensorAccessory.occupancySensorState.occupied && this.switchState.isOn) {
      this.log.debug('Occupancy is already ON.');
      return false;
    }
    if (!this.occupancySensorAccessory.occupancySensorState.occupied && !this.switchState.isOn) {
      this.log.debug('Occupancy is already OFF.');
      return false;
    }
    return true;
  }

  protected enoughTimeHasPassedSinceLastTrigger(): boolean {
    if (!this.occupancySensorAccessory.occupancySensorState.lastTriggeredAt) {
      return true;
    }
    const lastTriggeredTime = new Date(this.occupancySensorAccessory.occupancySensorState.lastTriggeredAt).getTime();
    const currentTime = Date.now();
    const timeDifference = currentTime - lastTriggeredTime;
    const enoughTimeHasPassed = timeDifference >= ((this.sensorConfig.newOccupancyTimeout ?? 0) * 1000);
    return enoughTimeHasPassed;
  }

  protected logNewOccupancyTimeoutRejection(): void {
    const timeoutSeconds = this.sensorConfig.newOccupancyTimeout ?? 0;
    const lastTriggeredAt = this.occupancySensorAccessory.occupancySensorState.lastTriggeredAt;
    const elapsedSeconds = lastTriggeredAt
      ? Math.max(0, (Date.now() - new Date(lastTriggeredAt).getTime()) / 1000)
      : timeoutSeconds;
    const remainingSeconds = Math.max(0, timeoutSeconds - elapsedSeconds);
    const timing = `${remainingSeconds.toFixed(1)}s remaining; configured ${timeoutSeconds}s`;
    this.log.info(`Ignoring activation: minimum time between triggers has not elapsed (${timing}).`);
  }

  protected enoughTimeHasPassedSinceLastUnoccupied(): boolean {
    const lastUnoccupiedAt = this.occupancySensorAccessory.occupancySensorState.lastUnoccupiedAt;
    if (!lastUnoccupiedAt) {
      return true;
    }
    return Date.now() - new Date(lastUnoccupiedAt).getTime() >= ((this.sensorConfig.newOccupancyCooldown ?? 0) * 1000);
  }

  protected logOccupancyCooldownRejection(): void {
    const cooldownSeconds = this.sensorConfig.newOccupancyCooldown ?? 0;
    const lastUnoccupiedAt = this.occupancySensorAccessory.occupancySensorState.lastUnoccupiedAt;
    const elapsedSeconds = lastUnoccupiedAt
      ? Math.max(0, (Date.now() - new Date(lastUnoccupiedAt).getTime()) / 1000)
      : cooldownSeconds;
    const remainingSeconds = Math.max(0, cooldownSeconds - elapsedSeconds);
    this.log.info(`Ignoring activation: occupancy cooldown active (${remainingSeconds.toFixed(1)}s remaining; configured ${cooldownSeconds}s).`);
  }

  protected otherSwitchesAreBlockingUnoccupyChange(): boolean {
    const blockingUnoccupySwitchTypes: SwitchType[] = [
      SwitchType.STAY_ON_SWITCH,
      SwitchType.OCCUPANCY_SWITCH,
    ];
    const switchAccessories = this.occupancySensorAccessory.switches;

    const blockingSwitchIsTurnedOn = Array.from(switchAccessories.values())
      .some(switchAccessory => switchAccessory.switchState.isOn
        && switchAccessory !== this
        && blockingUnoccupySwitchTypes.includes(switchAccessory.switchType));

    const prioritySwitchIsBlockingUnoccupy = this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchType === SwitchType.PRESENCE_SWITCH
      || this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchType === SwitchType.MASTER_SWITCH;
    return blockingSwitchIsTurnedOn || prioritySwitchIsBlockingUnoccupy;
  }

  protected getOccupancyDisablingSwitch(): SwitchAccessory | undefined {
    const switchAccessories = this.occupancySensorAccessory.switches;
    return Array.from(switchAccessories.values())
      .find(switchAccessory => switchAccessory.switchState.isOn
        && switchAccessory !== this
        && switchAccessory.switchType === SwitchType.DISABLE_OCCUPANCY_SWITCH);
  }

}
