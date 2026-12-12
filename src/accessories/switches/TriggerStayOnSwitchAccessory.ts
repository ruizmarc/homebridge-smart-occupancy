import { SwitchAccessory } from './SwitchAccessory.js';

export class TriggerStayOnSwitchAccessory extends SwitchAccessory {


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
      setTimeout(() => this.setStatus(false), this.MANUAL_STATUS_CHANGE_TIMEOUT);
      return;
    }

    this.log.info('Turned ON; no action required.');
    this.occupancySensorAccessory.updateStatusWithNewTriggerInfo(this.switchIdentifier, this.switchType);
    setTimeout(() => this.setStatus(false, { updateCharacteristic: true, triggerSwitchActions: false }), this.MANUAL_STATUS_CHANGE_TIMEOUT);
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

