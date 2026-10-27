param([int]$OwnerProcessId)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class RoomForegroundWindow {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect rect, int size);

    public static bool OwnerAlive(int owner) {
        try { using (var process = Process.GetProcessById(owner)) return !process.HasExited; }
        catch { return false; }
    }

    public static string Read(int owner) {
        var window = GetForegroundWindow();
        uint process;
        GetWindowThreadProcessId(window, out process);
        if (window == IntPtr.Zero || process == owner || !IsWindowVisible(window) || IsIconic(window)) return "null";
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        if (name.ToString() == "Progman" || name.ToString() == "WorkerW" || name.ToString().StartsWith("Shell_")) return "null";
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            Rect rect;
            if (DwmGetWindowAttribute(window, 9, out rect, Marshal.SizeOf(typeof(Rect))) != 0 && !GetWindowRect(window, out rect)) return "null";
            if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) return "null";
            return "{\"x\":" + rect.Left + ",\"y\":" + rect.Top + ",\"width\":" + (rect.Right - rect.Left) + ",\"height\":" + (rect.Bottom - rect.Top) + "}";
        } finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
    }
}
'@

while ([RoomForegroundWindow]::OwnerAlive($OwnerProcessId)) {
    [Console]::WriteLine([RoomForegroundWindow]::Read($OwnerProcessId))
    [Console]::Out.Flush()
    Start-Sleep -Milliseconds 150
}
