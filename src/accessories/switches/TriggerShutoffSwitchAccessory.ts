import { SwitchAccessory } from './SwitchAccessory.js';

export class TriggerShutoffSwitchAccessory extends SwitchAccessory {

  protected triggerSwitchOnActions(): void {
    this.log.info('Changed to ON.');
    setTimeout(() => {
      this.log.info('Cancelling unoccupy timer and setting occupancy OFF.');
      this.occupancySensorAccessory.cancelCurrentUnoccupancyTimer();
      const allSwitches = this.occupancySensorAccessory.switches.values();
      for (const switchAccessory of allSwitches) {
        this.log.debug(`Turning off switch ${switchAccessory.switchIdentifier} as part of shutoff action. ${switchAccessory.switchState.isOn}`);
        if (switchAccessory.switchState.isOn) {
          switchAccessory.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false });
        }
      }
      this.occupancySensorAccessory.setOccupancyStatus(false);
    }, this.MANUAL_STATUS_CHANGE_TIMEOUT);
  }

  protected triggerSwitchOffActions(): void {
    this.log.info('Changed to OFF.');
  }

}
