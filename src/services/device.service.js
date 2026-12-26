const DEVICE_OFFLINE_TIMEOUT_MS = 30_000;

function withDeviceStatus(device, now = Date.now()) {
  const ageMs = Math.max(0, now - device.lastUpdate);

  return {
    ...device,

    online: ageMs < DEVICE_OFFLINE_TIMEOUT_MS,

    ageMs,
  };
}

module.exports = {
  DEVICE_OFFLINE_TIMEOUT_MS,
  withDeviceStatus,
};
