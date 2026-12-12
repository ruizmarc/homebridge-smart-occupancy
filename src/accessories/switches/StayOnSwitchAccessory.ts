import { SwitchAccessory } from './SwitchAccessory.js';

export class StayOnSwitchAccessory extends SwitchAccessory {

  protected triggerSwitchOnActions(): void {
    if (!this.occupancySensorAccessory.occupancySensorState.occupied) {
      this.log.info('Ignoring activation: occupancy is OFF.');
      setTimeout(() => this.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false }), this.MANUAL_STATUS_CHANGE_TIMEOUT);
      return;
    }
    if (this.shouldCancelTimer()) {
      this.occupancySensorAccessory.cancelCurrentUnoccupancyTimer();
      this.occupancySensorAccessory.updateStatusWithNewTriggerInfo(this.switchIdentifier, this.switchType);
      this.log.info('Turned ON; keeping occupancy ON.');
      return;
    }
  }

  protected triggerSwitchOffActions(): void {
    if (!this.occupancySensorAccessory.occupancySensorState.occupied) {
      this.log.info('Ignoring deactivation: occupancy is already OFF.');
      return;
    }

    const shouldStartTimerToUnoccupy = !this.switchState.isOn
      && this.occupancySensorAccessory.occupancySensorState.occupied
      && !this.otherSwitchesAreBlockingUnoccupyChange();

    if (shouldStartTimerToUnoccupy) {
      this.occupancySensorAccessory.startUnoccupyTimer();
    }
  }
  
}

