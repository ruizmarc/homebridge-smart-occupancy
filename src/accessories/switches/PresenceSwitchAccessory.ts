import { Logging } from 'homebridge';
import { SmartOccupancyHomebridgePlatform } from '../../platform.js';
import { OccupancySensorConfig, SwitchConfig } from '../../types/configs.js';
import { StorageLayer } from '../../utils/StorageLayer.js';
import { OccupancySensorAccessory } from '../OccupancySensorAccessory.js';
import { SwitchAccessory } from './SwitchAccessory.js';

export class PresenceSwitchAccessory extends SwitchAccessory {

  constructor(
    platform: SmartOccupancyHomebridgePlatform,
    occupancySensorAccessory: OccupancySensorAccessory,
    switchConfig: SwitchConfig,
    sensorConfig: OccupancySensorConfig,
    log: Logging,
    storage?: StorageLayer,
  ) {
    super(platform, occupancySensorAccessory, switchConfig, sensorConfig, log, storage);

    this.occupancySensorAccessory.occupancyStatus$.subscribe((occupied) => {
      const occupancyMightChange = this.occupancyMightChange();
      if (!occupancyMightChange) {
        return;
      }
      this.setStatus(occupied, { updateCharacteristic: true, triggerSwitchActions: false });
      this.log.debug(`Occupancy changed to ${occupied ? 'ON' : 'OFF'}; updating switch state.`);
    });
  }

  protected triggerSwitchOnActions(): void {
    const occupancyMightChange = this.occupancyMightChange();
    if (!occupancyMightChange) {
      return;
    }

    if (!this.enoughTimeHasPassedSinceLastTrigger()) {
      this.logNewOccupancyTimeoutRejection();
      setTimeout(() => this.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false }), this.MANUAL_STATUS_CHANGE_TIMEOUT);
      return;
    }

    if (!this.enoughTimeHasPassedSinceLastUnoccupied()) {
      this.logOccupancyCooldownRejection();
      setTimeout(() => this.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false }), this.MANUAL_STATUS_CHANGE_TIMEOUT);
      return;
    }

    const occupancyDisablingSwitch = this.getOccupancyDisablingSwitch();
    if (occupancyDisablingSwitch) {
      this.log.debug(`Not changing occupancy: switch "${occupancyDisablingSwitch.switchIdentifier}" has disabled it.`);
      setTimeout(() => this.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false }), this.MANUAL_STATUS_CHANGE_TIMEOUT);
      return;
    }

    this.log.info('Turned ON; setting occupancy ON.');
    this.occupancySensorAccessory.setOccupancyStatus(true, { switchType: this.switchType, switchIdentifier: this.switchIdentifier });
  }

  protected triggerSwitchOffActions(): void {
    const occupancyMightChange = this.occupancyMightChange();
    if (!occupancyMightChange) {
      return;
    }
    const triggerSwitchIsMyself = this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchType === this.switchType
      && this.occupancySensorAccessory.occupancySensorState.triggeredBySwitchIdentifier === this.switchIdentifier;

    const shouldGoUnoccupied = !this.switchState.isOn
      && this.occupancySensorAccessory.occupancySensorState.occupied
      && triggerSwitchIsMyself;

    if (shouldGoUnoccupied) {
      this.log.info('Turned OFF; setting occupancy OFF.');
      this.occupancySensorAccessory.setOccupancyStatus(false, { switchType: this.switchType, switchIdentifier: this.switchIdentifier });
      return;
    }
  }
}
