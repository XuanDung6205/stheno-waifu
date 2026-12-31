export async function listAudioInputDevices(): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) {
        throw new Error("Trình duyệt không hỗ trợ liệt kê thiết bị âm thanh.");
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === "audioinput");
}

export async function getAudioInputConstraints(
    selectedDevice: string
): Promise<MediaTrackConstraints> {
    const constraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
    };
    if (!selectedDevice || selectedDevice === "default") return constraints;

    const devices = await listAudioInputDevices();
    const device =
        devices.find((item) => item.deviceId === selectedDevice) ??
        devices.find((item) => item.label === selectedDevice);
    if (!device) {
        if (
            selectedDevice === "Microphone Array (Realtek)" ||
            selectedDevice === "Default Windows Mic" ||
            selectedDevice === "Bluetooth Hands-Free"
        ) {
            console.warn(
                `[Stheno] Mic đã lưu "${selectedDevice}" không còn khả dụng; dùng mic mặc định của hệ thống.`
            );
            return constraints;
        }
        throw new Error("Không tìm thấy mic đã chọn. Hãy chọn lại thiết bị trong Cài đặt.");
    }

    return { ...constraints, deviceId: { exact: device.deviceId } };
}
