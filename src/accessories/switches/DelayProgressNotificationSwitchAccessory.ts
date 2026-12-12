import { Logging } from 'homebridge';
import { SmartOccupancyHomebridgePlatform } from '../../platform.js';
import { NotificationSwitchConfig, OccupancySensorConfig } from '../../types/configs.js';
import { OccupancySensorAccessory } from '../OccupancySensorAccessory.js';
import { SwitchAccessory } from './SwitchAccessory.js';
import { map, take, takeUntil, timer } from 'rxjs';
import { StorageLayer } from '../../utils/StorageLayer.js';

export class DelayProgressNotificationSwitchAccessory extends SwitchAccessory<NotificationSwitchConfig> {

  constructor(
    platform: SmartOccupancyHomebridgePlatform,
    occupancySensorAccessory: OccupancySensorAccessory,
    switchConfig: NotificationSwitchConfig,
    sensorConfig: OccupancySensorConfig,
    log: Logging,
    storage?: StorageLayer,
  ) {

    switchConfig.minimumNotificationTime ??= 0;
    switchConfig.notificationThreshold ??= 0;

    super(platform, occupancySensorAccessory, switchConfig, sensorConfig, log, storage);

    this.occupancySensorAccessory.timerStarted$.subscribe(() => {
      const timerDurationSeconds = this.occupancySensorAccessory.occupancySensorState.nextDelaySeconds * (this.switchConfig.notificationThreshold / 100);
      if (timerDurationSeconds && timerDurationSeconds < this.switchConfig.minimumNotificationTime) {
        return;
      }
      this.log.debug(`Will trigger after ${timerDurationSeconds}s.`);
      timer(timerDurationSeconds * 1000).pipe(
        takeUntil(
          this.occupancySensorAccessory.timerCancelled$
            .pipe(
              take(1),
              map((cancelledEvent) => {
                this.log.debug('Notification timer cancelled.');
                return cancelledEvent;
              }),
            ),
        ),
      ).subscribe(() => {
        this.log.info(`Triggered after ${timerDurationSeconds}s.`);
        this.setStatus(true);
      });
    });
  }

  protected triggerSwitchOnActions(): void {
    setTimeout(() => {
      this.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false });
      this.log.info('Turned OFF; no action required.');
    }, this.MANUAL_STATUS_CHANGE_TIMEOUT);
  }
  
  protected triggerSwitchOffActions(): void {
    this.log.warn('Is OFF; no action taken.');
  }
}

