// Persistent unique ID for this specific browser
export const getDeviceId = () => {
  let deviceId = localStorage.getItem('local_device_id');
  if (!deviceId) {
    deviceId = 'device_' + Math.random().toString(36).substr(2, 9);
    localStorage.setItem('local_device_id', deviceId);
  }
  return deviceId;
};