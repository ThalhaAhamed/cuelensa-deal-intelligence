# Client Lens for Google Meet

Client Lens shows the live answer or coaching cue in a private Windows window over Google Meet. **View source** opens a separate private evidence box with citations and links. Drag either window by its header. Use **Click-through** in the Lens header to choose whether clicks on the cue text reach Meet on supported layered Windows displays. The header and **View source** remain clickable in either mode.

1. In Chrome, open **Extensions**, enable **Developer mode**, and choose **Load unpacked**. Select this directory and copy the extension ID from **Details**.
2. From this directory, run `powershell -File .\windows\install.ps1 -ExtensionId YOUR_EXTENSION_ID`.
3. Open the extension’s **Options** from its Chrome toolbar menu. Save the address you use to sign into Cuelensa, then approve Chrome’s workspace and Windows companion permissions. Cuelensa stores the address in this Chrome profile.
4. Sign into Cuelensa from the same profile. Start a Meeting bot call with Client Lens on, open that Google Meet, and choose **Open Client Lens**. The extension finds the active call for that room. If the call hasn’t started, the Lens stays in standby.

The companion needs Windows 10 version 2004 or newer. It exits when Chrome closes the connection. Both native windows require Windows capture exclusion before they display cues. This applies to supported Windows capture paths. Verify the shared view before relying on it for private material.

Remove the companion by deleting the `HKCU:\Software\Google\Chrome\NativeMessagingHosts\ai.cuelensa.private_lens` registry key and the `%LOCALAPPDATA%\Cuelensa\PrivateLens` directory.
