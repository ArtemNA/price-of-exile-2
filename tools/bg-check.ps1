# Live checks of the hotkeys and the foreground watchdog that never disturb the user: the fake game
# and a test instance of the app run on a hidden desktop (tools/hidden-desktop.ps1). The test
# instance (POE_TEST_INSTANCE=1, debug builds only) sends no input, takes no focus, installs no
# keyboard or mouse hooks, shows no tray icon and registers only F13-F24 (RegisterHotKey is shared
# by every desktop of the session). The window "in front" and the hotkey presses come from a command
# file (src-tauri/src/test_trigger.rs), since on a hidden desktop GetForegroundWindow is always 0.
# What only a real press and the user's desktop can show (RegisterHotKey delivering a key, the copy
# keys reaching the game) is a separate check with the user's permission (CLAUDE.md).
#
#   npx tauri build --debug --no-bundle --config src-tauri/tauri.dev.conf.json
#   powershell -NoProfile -ExecutionPolicy Bypass -File tools/bg-check.ps1 [-Out <folder for screenshots>] [-Theme graphite|ee2|price-of-exile-2]
#
# Uses the dev settings (%APPDATA%\com.artemna.price-of-exile-2.dev\settings.json): backs them up,
# puts test hotkeys there and restores them at the end.

param(
  [string]$Out = (Join-Path $env:TEMP 'poe2-bg-check'),
  # The theme to check: '' = the build's default (Graphite), 'ee2', or 'price-of-exile-2' (ours, two columns).
  # Graphite and EE2 share the EE2 layout (the item editor in its popover).
  [string]$Theme = '',
  # A picture for the fake game instead of its text (README screenshots): the card's screenshot is
  # then also taken over it, as the overlay stands over the game ("<name>-scene.png").
  [string]$Backdrop = '',
  # The popup position setting ('center' or 'opposite-cursor') and the item whose listings get the
  # card: with 'opposite-cursor' and a unique that has related items, they stand beside the column
  # and the card must still touch the listings (the PoE1 app's bug in 0.1.20).
  [string]$Position = '',
  [string]$CardItem = '',
  # The interface language ('en', 'uk', 'ru'; '' = the dev settings' own): the layout checks (12.)
  # catch texts that do not fit in it.
  [string]$Ui = ''
)

$ErrorActionPreference = 'Stop'
# The EE2 layout (Graphite, EE2) or ours; screenshots are named after the theme.
$ee2Layout = $Theme -ne 'price-of-exile-2'
$shotPrefix = if ($Theme) { $Theme } else { 'graphite' }
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'hidden-desktop.ps1')

Add-Type -AssemblyName System.Drawing
Add-Type -Name Win -Namespace BgCheck -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
[DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
public delegate bool EnumProc(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumDesktopWindows(IntPtr desk, EnumProc fn, IntPtr l);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr OpenDesktop(string name, int flags, bool inherit, uint access);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
'@

$exe = Join-Path $root 'src-tauri\target\debug\price-of-exile-2.exe'
if (-not (Test-Path $exe)) { throw "No debug build: $exe" }
$settingsFile = Join-Path $env:APPDATA 'com.artemna.price-of-exile-2.dev\settings.json'
$logFile = Join-Path $env:LOCALAPPDATA 'com.artemna.price-of-exile-2.dev\logs\Price of Exile 2 Dev.log'
$work = Join-Path $env:TEMP "poe2-bg-check-$PID"
New-Item -ItemType Directory -Force $work, $Out | Out-Null
$trigger = Join-Path $work 'trigger.txt'
$itemFile = Join-Path $root 'scripts\fake-game-item.txt'
$game = 'PoE Fake Game'
# Ctrl+Alt+Shift + F20/F21/F22: keys no user presses, so the test instance may register them.
$keys = @{ price = 'Ctrl+Alt+Shift+F20'; item = 'Ctrl+Alt+Shift+F21'; settings = 'Ctrl+Alt+Shift+F22'; runes = 'Ctrl+Alt+Shift+F23'; reader = 'Ctrl+Alt+Shift+F24' }
$F20 = 0x83; $MODS = 0x4007 # MOD_NOREPEAT | ALT | CTRL | SHIFT

$results = New-Object System.Collections.Generic.List[object]
function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
  $results.Add([pscustomobject]@{ Check = $Name; Ok = $Ok; Detail = $Detail })
  Write-Host ("{0}  {1}  {2}" -f ($(if ($Ok) { 'PASS' } else { 'FAIL' })), $Name, $Detail)
}

# The app's log lines since the start, gathered here: the app keeps one log file and starts it anew
# past LOG_MAX_BYTES (rotation), which can happen in the middle of a run; reading from a fixed offset
# then saw nothing more.
$script:logPos = if (Test-Path $logFile) { (Get-Item $logFile).Length } else { 0 }
$script:logText = New-Object Text.StringBuilder
function NewLog {
  if (Test-Path $logFile) {
    $fs = [IO.File]::Open($logFile, 'Open', 'Read', 'ReadWrite')
    try {
      if ($fs.Length -lt $script:logPos) { $script:logPos = 0 } # rotated: the new file from its start
      [void]$fs.Seek($script:logPos, 'Begin')
      $reader = New-Object IO.StreamReader($fs)
      $chunk = $reader.ReadToEnd()
      $script:logPos = $fs.Position
      [void]$script:logText.Append($chunk)
    } finally { $fs.Close() }
  }
  $script:logText.ToString() -split "`r?`n"
}
function WaitLog([string]$Pattern, [int]$TimeoutMs = 3000, [int]$From = 0) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
    $lines = @(NewLog)
    for ($i = $From; $i -lt $lines.Count; $i++) { if ($lines[$i] -match $Pattern) { return [pscustomobject]@{ Line = $lines[$i]; Ms = $sw.ElapsedMilliseconds } } }
    Start-Sleep -Milliseconds 20
  }
  $null
}
function LogCount { @(NewLog).Count }
function Send([string[]]$Lines) {
  while (Test-Path $trigger) { Start-Sleep -Milliseconds 10 }
  [IO.File]::WriteAllLines("$trigger.tmp", $Lines)
  Move-Item -Force "$trigger.tmp" $trigger
}

function Windows {
  [void][BgHiddenDesktop]::Ensure($script:BgDesktopName)
  $desk = [BgCheck.Win]::OpenDesktop($script:BgDesktopName, 0, $false, 0x10000000)
  $found = New-Object System.Collections.Generic.List[object]
  [void][BgCheck.Win]::EnumDesktopWindows($desk, { param($h, $l)
      $sb = New-Object System.Text.StringBuilder 256; [void][BgCheck.Win]::GetWindowText($h, $sb, 256)
      $found.Add([pscustomobject]@{ Hwnd = $h; Title = $sb.ToString(); Visible = [BgCheck.Win]::IsWindowVisible($h) }); $true }, [IntPtr]::Zero)
  $found
}
# The overlay over the game, as the user sees it (PrintWindow gives a window's transparent parts in
# black): the page draws the part of the game's picture it covers under itself (test command
# `backdrop`), then its snapshot goes onto the game's, cropped to the overlay and some of the scene.
function SceneShot([string]$Name, [int]$Margin = 80, [int[]]$Span = $null) {
  $game = WindowNamed 'PoE Fake Game'
  $pop = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
  if (-not $game -or -not $pop) { return }
  $g = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetWindowRect($game.Hwnd, [ref]$g)
  $p = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetWindowRect($pop.Hwnd, [ref]$p)
  $gamePng = Shot $game.Hwnd "$Name-game"
  $scene = [Drawing.Bitmap]::FromFile($gamePng)
  # The part of the game under the popup, as a data: URL for the page.
  $under = $scene.Clone([Drawing.Rectangle]::new($p.L - $g.L, $p.T - $g.T, $p.R - $p.L, $p.B - $p.T), $scene.PixelFormat)
  $ms = New-Object IO.MemoryStream; $under.Save($ms, [Drawing.Imaging.ImageFormat]::Jpeg); $under.Dispose()
  $urlFile = Join-Path $work 'backdrop.txt'
  [IO.File]::WriteAllText($urlFile, 'data:image/jpeg;base64,' + [Convert]::ToBase64String($ms.ToArray()))
  $n = LogCount
  Send @("backdrop popup $urlFile"); [void](WaitLog 'backdrop drawn' 3000 $n); Start-Sleep -Milliseconds 500
  $popPng = Shot $pop.Hwnd "$Name-popup"
  $over = [Drawing.Bitmap]::FromFile($popPng)
  $gr = [Drawing.Graphics]::FromImage($scene); $gr.DrawImage($over, $p.L - $g.L, $p.T - $g.T, $over.Width, $over.Height); $gr.Dispose(); $over.Dispose()
  # The EE2 layout's window is mostly transparent: keep `$Span` (left and right in the page: the
  # column and the card) and some scene around it; ours: the window and a margin. Never the game's
  # title bar.
  $client = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetClientRect($game.Hwnd, [ref]$client)
  $caption = ($g.B - $g.T) - $client.B - [int](($g.R - $g.L - $client.R) / 2)
  $left = if ($ee2Layout -and $Span) { $p.L - $g.L + $Span[0] - $Margin } else { $p.L - $g.L - $Margin }
  $right = if ($ee2Layout -and $Span) { $p.L - $g.L + $Span[1] + $Margin } else { $p.R - $g.L + $Margin }
  $x = [int][Math]::Max(0, $left); $y = [Math]::Max($caption, $p.T - $g.T - $Margin)
  $w = [int][Math]::Min($scene.Width - $x, $right - $x); $h = [Math]::Min($scene.Height - $y, $p.B - $g.T + $Margin - $y)
  $crop = $scene.Clone([Drawing.Rectangle]::new($x, $y, $w, $h), $scene.PixelFormat); $scene.Dispose()
  $path = Join-Path $Out "$Name-scene.png"; $crop.Save($path); $crop.Dispose()
  Remove-Item $gamePng, $popPng -ErrorAction SilentlyContinue
  [IO.File]::WriteAllText($urlFile, ''); Send @("backdrop popup $urlFile"); Start-Sleep -Milliseconds 300
  Write-Host "  $path"
}

function WindowNamed([string]$Title) { Windows | Where-Object { $_.Title -eq $Title } | Select-Object -First 1 }
function Shot([IntPtr]$Hwnd, [string]$Name) {
  $r = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetWindowRect($Hwnd, [ref]$r)
  $w = $r.R - $r.L; $h = $r.B - $r.T
  if ($w -le 0 -or $h -le 0) { return }
  $bmp = New-Object Drawing.Bitmap $w, $h; $g = [Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc(); [void][BgCheck.Win]::PrintWindow($Hwnd, $hdc, 2); $g.ReleaseHdc($hdc); $g.Dispose()
  $path = Join-Path $Out "$Name.png"; $bmp.Save($path); $bmp.Dispose(); $path
}

$backup = if (Test-Path $settingsFile) { [IO.File]::ReadAllText($settingsFile) } else { $null }
$procs = @()
try {
  # Test hotkeys in the dev settings; chat commands and stash presets keep theirs and are not
  # registered (not F13-F24).
  $json = if ($backup) { $backup | ConvertFrom-Json } else { [pscustomobject]@{ settings = [pscustomobject]@{} } }
  $hk = [ordered]@{ 'price-check' = $keys.price; 'item-check' = $keys.item; wiki = $null; poedb = $null; 'craft-of-exile' = $null
    'stash-search' = $null; 'stash-panel' = $null; browser = $null; settings = $keys.settings; runes = $keys.runes; 'price-reader' = $keys.reader }
  $json.settings | Add-Member -Force -NotePropertyName hotkeys -NotePropertyValue ([pscustomobject]$hk)
  if ($Theme) { $json.settings | Add-Member -Force -NotePropertyName theme -NotePropertyValue $Theme } else { $json.settings.PSObject.Properties.Remove('theme') }
  if ($Position) { $json.settings | Add-Member -Force -NotePropertyName popupPosition -NotePropertyValue $Position }
  if ($Ui) { $json.settings | Add-Member -Force -NotePropertyName uiLanguage -NotePropertyValue $Ui }
  # At the current settings version, so an older dev file's one-time theme reset (THEME_RESET_VERSION)
  # does not undo the theme picked here.
  $version = [int]([regex]::Match((Get-Content (Join-Path $root 'src\app\constants.ts') -Raw), 'SETTINGS_VERSION = (\d+)').Groups[1].Value)
  $json.settings | Add-Member -Force -NotePropertyName configVersion -NotePropertyValue $version
  # The listed item's card starts from the default (the eye), whatever the dev settings had.
  if ($json.settings.priceCheck) { $json.settings.priceCheck.PSObject.Properties.Remove('listingCard') }
  New-Item -ItemType Directory -Force (Split-Path $settingsFile) | Out-Null
  [IO.File]::WriteAllText($settingsFile, ($json | ConvertTo-Json -Depth 32))

  $ps = (Get-Command powershell).Source
  $gameArgs = if ($Backdrop) { ' -Background "' + $Backdrop + '" -HideText' } else { '' }
  $procs += Start-BgHidden -Exe $ps -Arguments "-NoProfile -STA -ExecutionPolicy Bypass -File `"$root\scripts\fake-game.ps1`" -X 0 -Y 0$gameArgs" -WorkingDirectory $root
  $env:POE_TEST_INSTANCE = '1'; $env:POE_TEST_TRIGGER = $trigger; $env:POE_GAME_TITLE = $game; $env:POE_KEEP_POPUP = '1'
  $procs += Start-BgHidden -Exe $exe -Arguments '' -WorkingDirectory $root
  Remove-Item Env:POE_TEST_INSTANCE, Env:POE_TEST_TRIGGER, Env:POE_GAME_TITLE, Env:POE_KEEP_POPUP

  $ready = WaitLog 'not registered, only F13' 30000
  Check 'test instance started, hotkeys outside F13-F24 skipped' ($null -ne $ready) "$($ready.Line)"
  Start-Sleep -Seconds 3 # the pages load and send the settings
  $main = WindowNamed 'Price of Exile 2'
  Check 'settings window renders on the hidden desktop' ($null -ne $main -and $main.Visible)
  if ($main) { $p = Shot $main.Hwnd 'settings-start'; Write-Host "  $p" }
  $gameWin = WindowNamed $game
  Check 'fake game on the hidden desktop' ($null -ne $gameWin)
  # WebView2 memory target: the app sets Low on every window and a test instance reads it back
  # (platform::low_memory_target); the built-in browser is not opened here.
  $levels = @(NewLog | Where-Object { $_ -match '\[test\] memory target (\S+): (\w+)' } | ForEach-Object { "$($Matches[1])=$($Matches[2])" } | Sort-Object -Unique)
  $wanted = @('main', 'popup', 'toast')
  $low = @($wanted | Where-Object { "$_=Low" -in $levels })
  Check 'WebView2 memory target Low on main, popup and toast' ($low.Count -eq $wanted.Count) ($levels -join ', ')

  # 1. A lost foreground event: the watchdog notices within FOREGROUND_WATCHDOG_PERIOD (250 ms).
  $n = LogCount
  Send @("front-missed $game")
  $fixed = WaitLog 'game state was out of date' 2000 $n
  Check 'watchdog fixes a missed switch into the game' ($null -ne $fixed) "$($fixed.Ms) ms: $($fixed.Line)"
  $n = LogCount
  Send @("item $itemFile", "hotkey $($keys.price)")
  $read = WaitLog 'Item text read' 3000 $n
  Start-Sleep -Milliseconds 1500
  $popup = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
  Check 'price check after the fix' ($null -ne $read -and $popup.Visible) "$($read.Line)"
  if ($popup) { $p = Shot $popup.Hwnd 'popup-after-watchdog'; Write-Host "  $p" }

  # 2. Many quick switches (with and without the event), then the price check.
  $n = LogCount
  $flips = foreach ($i in 1..40) { if ($i % 3) { 'front none'; "front $game" } else { 'front-missed none'; "front-missed $game" } }
  foreach ($f in $flips) { Send @($f); Start-Sleep -Milliseconds 50 }
  Send @("front $game")
  Start-Sleep -Milliseconds 600
  Send @("item $itemFile", "hotkey $($keys.price)")
  $read = WaitLog 'Item text read' 3000 $n
  Check 'price check after 80 quick switches' ($null -ne $read)

  # 3. Another process holds the price check key while the game comes to the front.
  Send @('front none'); Start-Sleep -Milliseconds 400
  $holderScript = Join-Path $work 'hold-key.ps1'
  Set-Content $holderScript @"
Add-Type -Name H -Namespace X -MemberDefinition '[DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint m, uint v);'
if ([X.H]::RegisterHotKey([IntPtr]::Zero, 1, $MODS, $F20)) { Start-Sleep -Seconds 5 } else { exit 3 }
"@
  $holder = Start-BgHidden -Exe $ps -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$holderScript`"" -WorkingDirectory $work
  $procs += $holder
  Start-Sleep -Milliseconds 1500
  $n = LogCount
  Send @("front $game")
  $failed = WaitLog 'Failed to register hotkey .*F20' 2000 $n
  Check 'held key: one "Failed to register" line' ($null -ne $failed) "$($failed.Line)"
  $again = WaitLog 'registered now' 8000 $n
  $failedLines = @(NewLog | Select-Object -Skip $n | Where-Object { $_ -match 'Failed to register hotkey' }).Count
  Check 'watchdog registers it once released' ($null -ne $again -and $failedLines -eq 1) "Failed lines: $failedLines; $($again.Line)"
  $holder.WaitForExit(3000) | Out-Null
  Check 'the holder really held the key' ($holder.ExitCode -eq 0) "exit $($holder.ExitCode)"

  # 4. Settings closed as a user closes them (hidden), then the settings hotkey shows them.
  if ($main) {
    [void][BgCheck.Win]::PostMessage($main.Hwnd, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
    Start-Sleep -Milliseconds 800
    $hidden = -not [BgCheck.Win]::IsWindowVisible($main.Hwnd)
    Send @("hotkey $($keys.settings)")
    Start-Sleep -Milliseconds 800
    Check 'settings hotkey shows the closed settings window' ($hidden -and [BgCheck.Win]::IsWindowVisible($main.Hwnd)) "hidden after close: $hidden"
  }
  # 5. Item editor: another rune in a socket, Reset, a catalyst on a ring (the page clicks for the test;
  # a click that opens something waits for the page to draw it before the next one).
  $bow = Join-Path $root 'tests\fixtures\items\bow-runes-crafted.txt'
  function Filters([int]$From) {
    Send @('text popup [data-test=filters]')
    # Only the stat filters: the editor below them lists runes with their mods too.
    $line = (WaitLog '\[test\] text \[data-test=filters\]: ' 3000 $From).Line
    if ($line) { ($line -split 'SOCKETS|QUALITY')[0] }
  }
  function Popup([string]$Item) {
    $n = LogCount
    Send @("front $game", "item $Item", "hotkey $($keys.price)")
    [void](WaitLog 'Item text read' 3000 $n)
    Start-Sleep -Milliseconds 1500
  }
  function PopupShot([string]$Name) {
    $w = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
    if ($w) { $p = Shot $w.Hwnd $Name; Write-Host "  $p" }
  }
  Popup $bow
  if ($ee2Layout) {
    Send @('click popup [data-test=editor-button]'); Start-Sleep -Milliseconds 800
    PopupShot "$shotPrefix-editor-bow"
    Send @('click popup [data-test=socket-0]'); Start-Sleep -Milliseconds 400; Send @('click popup [data-test="augment-Greater Adept Rune"]'); Start-Sleep -Milliseconds 1200
    Send @('click popup [data-test=editor-button]'); Start-Sleep -Milliseconds 800
    PopupShot "$shotPrefix-editor-bow-edited"
    Popup $itemFile
    Send @('click popup [data-test=editor-button]'); Start-Sleep -Milliseconds 300
    Send @('click popup [data-test="catalyst-Adaptive Catalyst"]'); Start-Sleep -Milliseconds 1200
    PopupShot "$shotPrefix-editor-ring-catalyst"
  } else {
    $n = LogCount
    $before = Filters $n
    Check 'bow: no Dexterity before the edit' ($before -match 'Physical Damage' -and $before -notmatch 'Dexterity') "$before"
    PopupShot "$shotPrefix-editor-bow"
    $n = LogCount
    Send @('click popup [data-test=socket-0]'); Start-Sleep -Milliseconds 400; Send @('click popup [data-test="augment-Greater Adept Rune"]'); Start-Sleep -Milliseconds 1200
    $after = Filters $n
    Check 'bow: Greater Adept Rune in socket 1 gives a Dexterity filter' ($after -match 'Dexterity') "$after"
    PopupShot "$shotPrefix-editor-bow-edited"
    $n = LogCount
    Send @('click popup [data-test=editor-reset]'); Start-Sleep -Milliseconds 1000
    $reset = Filters $n
    Check 'bow: Reset brings the copied item back' ($reset -match 'Physical Damage' -and $reset -notmatch 'Dexterity') "$reset"
    Popup $itemFile
    $n = LogCount
    $ring = Filters $n
    Send @('click popup [data-test=editor-toggle]'); Start-Sleep -Milliseconds 400; Send @('click popup [data-test="catalyst-Adaptive Catalyst"]'); Start-Sleep -Milliseconds 1200
    $n = LogCount
    $quality = Filters $n
    Check 'ring: 20% Adaptive Catalyst raises Strength from 12 to 14' ($ring -match '12 total to Strength' -and $quality -match '14 total to Strength') "$quality"
    PopupShot "$shotPrefix-editor-ring-catalyst"
  }

  # 6. The listed item's card: the listings come from saved trade answers (no request to the site),
  # the pointer is sent by the page itself (mouseenter/mousemove with or without shiftKey). First
  # the default setting, the eye at the start of each row; then "Shift + hover", picked in the
  # settings window as the user picks it.
  $search = Join-Path $root 'tests\fixtures\trade2-search-listing-card.json'
  $fetch = Join-Path $root 'tests\fixtures\trade2-fetch-listing-card.json'
  # The saved answers first: a unique searches as soon as it opens.
  $n = LogCount
  Send @("trade $search $fetch"); [void](WaitLog 'trade answers from files' 3000 $n)
  Popup $(if ($CardItem) { $CardItem } else { $itemFile })
  Send @('click popup [data-test=search]'); Start-Sleep -Milliseconds 2500
  function Rect([string]$Selector) {
    $n = LogCount
    Send @("rect popup $Selector")
    $line = (WaitLog ('\[test\] rect ' + [regex]::Escape($Selector) + ': ') 3000 $n).Line
    if ($line -match ': (-?\d+) (-?\d+) (-?\d+) (-?\d+)$') { @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3], [int]$Matches[4]) }
  }
  function CardText([string]$Pointer, [string]$Target = 'listing-row') {
    if ($Pointer) { Send @("$Pointer popup [data-test=$Target]"); Start-Sleep -Milliseconds 600 }
    $n = LogCount
    Send @('text popup [data-test=listing-card]')
    $line = (WaitLog '\[test\] text \[data-test=listing-card\]: ' 3000 $n).Line
    if ($line) { $line -replace '^.*\[data-test=listing-card\]: ', '' }
  }
  $plain = CardText 'hover-shift'
  Check 'card (eye): Shift + hover on the row alone shows no card' ($plain -eq 'no such element') "$plain"
  # The card's labels are in the interface language (-Ui).
  $itemLevelLabel = 'Item Level|Рівень предмета|Уровень предмета'
  $card = CardText 'hover' 'listing-eye'
  Check 'card (eye): pointing at the eye, no key, shows the listed item with tiers' ($card -match $itemLevelLabel -and $card -match '\b[PS]\d\b') "$card"
  # The card stands right beside the listings, its arrow in the 10 px gap: not beyond what else
  # stands beside the column (related items, the rate limiting tab).
  $cardBox = Rect '[data-test=listing-card]'; $rowBox = Rect '[data-test=listing-row]'
  $gap = if ($cardBox -and $rowBox) { if ($cardBox[2] -le $rowBox[0]) { $rowBox[0] - $cardBox[2] } else { $cardBox[0] - $rowBox[2] } } else { $null }
  Check 'card (eye): right beside the listings (gap 0-20 px)' ($null -ne $gap -and $gap -ge 0 -and $gap -le 20) "card $($cardBox -join ','); row $($rowBox -join ','); gap $gap"
  PopupShot "$shotPrefix-listing-card-eye"
  if ($Backdrop) {
    # The column is about 16 px wider than its rows on each side.
    $span = if ($cardBox -and $rowBox) { @([Math]::Min($cardBox[0], $rowBox[0] - 16), [Math]::Max($cardBox[2], $rowBox[2] + 16)) } else { $null }
    SceneShot "$shotPrefix-listing-card-eye" -Span $span
  }
  $gone = CardText 'unhover' 'listing-eye'
  Check 'card (eye): gone when the pointer leaves the eye' ($gone -eq 'no such element') "$gone"
  # The delay from the pointer on the eye to the frame with the card (the page reports it once per
  # showing, with the window's width then). The EE2 theme widens its window for the card: the card
  # must wait for it (844 px without the card centred, 1500 with it; beside the game's side 980), never show squeezed.
  $ms = @(); $widths = @(); $reports = @()
  foreach ($i in 1..7) {
    $n = LogCount
    Send @('hover popup [data-test=listing-eye]'); Start-Sleep -Milliseconds 1200
    $lines = @(NewLog | Select-Object -Skip $n | ForEach-Object { [regex]::Match($_, '\[card\] drawn in (\d+) ms, window (\d+) px') } | Where-Object { $_.Success })
    $reports += $lines.Count
    if ($lines.Count) { $ms += [int]$lines[0].Groups[1].Value; $widths += [int]$lines[0].Groups[2].Value }
    Send @('unhover popup [data-test=listing-eye]'); Start-Sleep -Milliseconds 400
  }
  function Median($xs) { $s = @($xs | Sort-Object); if ($s.Count) { $s[[int][math]::Floor($s.Count / 2)] } else { -1 } }
  $range = if ($ms.Count) { "$(($ms | Measure-Object -Minimum).Minimum)-$(($ms | Measure-Object -Maximum).Maximum)" } else { 'none' }
  Write-Host "  card delay: median $(Median $ms) ms ($range), window $($widths -join ','), reports per hover $($reports -join ',')"
  Check 'card (eye): drawn once per hover, within 100 ms of the pointer (median)' ((@($reports | Where-Object { $_ -ne 1 }).Count -eq 0) -and (Median $ms) -le 100) "ms $($ms -join ','); reports $($reports -join ',')"
  if ($ee2Layout) {
    # The column (460 px) and the card's room (520 px) at least: centred 1500, beside the column 980; squeezed
    # it was 844 or less.
    Check 'card (eye, EE2): first drawn in the widened window, never squeezed' ($widths.Count -eq 7 -and ($widths | Measure-Object -Minimum).Minimum -ge 980) "widths $($widths -join ',')"
  }
  Send @('click main [data-test=section-price-check]'); Start-Sleep -Milliseconds 600
  Send @('click main [data-test=listing-card-keybind]'); Start-Sleep -Milliseconds 1500
  $n = LogCount
  Send @('text popup [data-test=listing-eye]')
  $eye = (WaitLog '\[test\] text \[data-test=listing-eye\]: ' 3000 $n).Line
  Check 'card (Shift): the eyes are gone with the setting' ($eye -match 'no such element') "$eye"
  $plain = CardText 'hover'
  Check 'card (Shift): no card on hover without Shift' ($plain -eq 'no such element') "$plain"
  $card = CardText 'hover-shift'
  Check 'card (Shift): Shift + hover shows the listed item with tiers' ($card -match $itemLevelLabel -and $card -match '\b[PS]\d\b') "$card"
  PopupShot "$shotPrefix-listing-card"
  $gone = CardText 'unhover'
  Check 'card (Shift): gone when the pointer leaves the row' ($gone -eq 'no such element') "$gone"

  # 7. Import from Exiled Exchange 2: the button reads EE2's settings file and shows what it found
  # (counts only in the log); Replace is not pressed, so nothing of the user's EE2 setup is taken.
  $ee2Config = Join-Path $env:APPDATA 'exiled-exchange-2\apt-data\config.json'
  foreach ($part in 'stash', 'map') {
    $section = if ($part -eq 'stash') { 'stash-search' } else { 'map-check' }
    Send @("click main [data-test=section-$section]"); Start-Sleep -Milliseconds 600
    Send @("click main [data-test=ee2-import-$part]"); Start-Sleep -Milliseconds 1000
    $n = LogCount
    Send @("text main [data-test=ee2-import-$part-text]")
    $found = (WaitLog "\[test\] text \[data-test=ee2-import-$part-text\]: " 3000 $n).Line -replace '^.*-text\]: ', ''
    $expected = if (-not (Test-Path $ee2Config)) { 'not found' } elseif ($part -eq 'stash') { '\d+\D+\d+' } else { '\d+' } # counts, in any UI language
    Check "import from EE2 ($part): the summary of what EE2 has" ($found -match $expected) "$found"
  }

  # 8. A number field (a stat's minimum) keeps its number on focus, and Backspace erases one digit
  # (PoE1 0.1.24: a click blanked it and Backspace did nothing). Keys go to the page's window by
  # PostMessage; if they do not reach it there, the page erases as Backspace does (test command).
  $jewel = Join-Path $root 'tests\fixtures\items\jewel.txt'
  $min = '[data-test=roll-min] input'
  function FieldValue {
    $n = LogCount
    Send @("value popup $min")
    $line = (WaitLog ('\[test\] value ' + [regex]::Escape($min) + ': ') 3000 $n).Line
    if ($line -match ': "(.*)"$') { $Matches[1] } elseif ($line) { '<none>' }
  }
  function SearchQuery {
    $n = LogCount
    Send @('click popup [data-test=search]')
    (WaitLog '\[test\] search query ' 4000 $n).Line
  }
  Popup $jewel
  $before = FieldValue
  Send @("focus popup $min"); Start-Sleep -Milliseconds 400
  $focused = FieldValue
  Check 'number field: keeps its number on focus' ($before -match '^\d' -and $focused -eq $before) "before '$before', focused '$focused'"
  $pop = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
  # WebView2's page window, a few levels down: the one Chromium reads keys from.
  function FindChild([IntPtr]$Parent, [string]$Class, [int]$Depth = 0) {
    $child = [IntPtr]::Zero
    while (($child = [BgCheck.Win]::FindWindowEx($Parent, $child, $null, $null)) -ne [IntPtr]::Zero) {
      $sb = New-Object System.Text.StringBuilder 256; [void][BgCheck.Win]::GetClassName($child, $sb, 256)
      if ($sb.ToString() -eq $Class) { return $child }
      if ($Depth -lt 6) { $found = FindChild $child $Class ($Depth + 1); if ($found -ne [IntPtr]::Zero) { return $found } }
    }
    [IntPtr]::Zero
  }
  $widget = if ($pop) { FindChild $pop.Hwnd 'Chrome_RenderWidgetHostHWND' } else { [IntPtr]::Zero }
  if ($widget -ne [IntPtr]::Zero) {
    [void][BgCheck.Win]::PostMessage($widget, 0x100, [IntPtr]0x08, [IntPtr]0x000E0001) # WM_KEYDOWN VK_BACK
    [void][BgCheck.Win]::PostMessage($widget, 0x102, [IntPtr]0x08, [IntPtr]0x000E0001) # WM_CHAR
    [void][BgCheck.Win]::PostMessage($widget, 0x101, [IntPtr]0x08, [IntPtr]([int64]0xC00E0001)) # WM_KEYUP
    Start-Sleep -Milliseconds 400
  }
  $posted = FieldValue
  $byKey = $posted -ne $focused
  if (-not $byKey) { Send @("erase popup $min"); Start-Sleep -Milliseconds 400 }
  $erased = FieldValue
  $how = if ($byKey) { 'Backspace by PostMessage' } else { "PostMessage did not reach the page (widget $widget), erased by the page" }
  Check 'number field: Backspace erases one digit' ($focused.Length -gt 0 -and $erased -eq $focused.Substring(0, [Math]::Max(0, $focused.Length - 1))) "$how; '$focused' -> '$erased'"
  foreach ($i in 1..6) { if ((FieldValue) -ne '') { Send @("erase popup $min"); Start-Sleep -Milliseconds 200 } }
  $empty = FieldValue
  # One search only, after the edit: a search with the saved answers keeps fetching for a while,
  # and a click meanwhile does nothing. Editing a stat's range turns its filter on; the first field
  # is the first stat filter of the query.
  $query = SearchQuery
  $first = if ($query -match '"filters":\[(\{[^{}]*(\{[^{}]*\})?[^{}]*\})') { $Matches[1] } else { '<no query>' }
  Check 'number field: erased to nothing, the search goes without that bound' ($empty -eq '' -and $first -match '"id"' -and $first -notmatch '"min"' -and $first -notmatch '"disabled":true') "field '$empty'; first stat filter $first"

  # 8b. The first click into a number field selects its whole number, so typing replaces it, and
  # Ctrl+A selects it again (PoE1 0.1.27). The press is the page's own mousedown at the field; the
  # popup counts as in front ("front-missed": no foreground event, which would hide it), so the host
  # gives it the keyboard. Typing and Ctrl+A are sent by the page: real keys do not reach the page
  # on a hidden desktop (8.). A second click's caret and a drag over part of the number are the
  # field's native behaviour and need real mouse input: not checked here.
  function FieldSelection {
    $n = LogCount
    Send @("selection popup $min")
    $line = (WaitLog ('\[test\] selection ' + [regex]::Escape($min) + ': ') 3000 $n).Line
    if ($line -match ': (\d+) (\d+) "(.*)"$') { @([int]$Matches[1], [int]$Matches[2], $Matches[3]) }
  }
  # The field above was left focused, and on a hidden desktop no blur ends its editing (a real
  # window loses the focus when the popup hides): end it as that would. Then the jewel again, its
  # number back. It must have 2+ digits, so a digit typed after the caret ("107") or before it
  # ("710") cannot pass for one typed over a selection.
  Send @("blur popup $min"); Start-Sleep -Milliseconds 200
  Popup $jewel
  $old = FieldValue
  $pop = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
  Send @("front-missed $($pop.Title)")
  $box = Rect $min
  if ($box) { Send @("press popup $([int](($box[0] + $box[2]) / 2)) $([int](($box[1] + $box[3]) / 2))") }
  Start-Sleep -Milliseconds 600
  $sel = FieldSelection
  Check 'number field: the first click selects the whole number' ($old -match '^\d{2,}$' -and $sel -and $sel[2] -eq $old -and $sel[0] -eq 0 -and $sel[1] -eq $old.Length) "number '$old'; selection $($sel -join ' ')"
  Send @('type popup 7'); Start-Sleep -Milliseconds 300
  $typed = FieldValue
  Check 'number field: a digit typed after that click replaces the number' ($old -match '^\d{2,}$' -and $typed -eq '7') "'$old' -> '$typed'"
  Send @('type popup 123'); Start-Sleep -Milliseconds 300
  Send @('key popup ctrl+KeyA'); Start-Sleep -Milliseconds 300
  $all = FieldSelection
  Check 'number field: Ctrl+A selects the whole number' ($all -and $all[2] -eq '7123' -and $all[0] -eq 0 -and $all[1] -eq 4) "selection $($all -join ' ')"
  Send @("front-missed $game")

  # 9. A price check right after a map check is as tall as any price check (PoE1 0.1.24: the map
  # check's late size squeezed it), and the fitted map check has its scrollbar back.
  $waystone = Join-Path $root 'tests\fixtures\items\waystone.txt'
  function PopupHeight {
    $w = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
    $r = New-Object BgCheck.Win+RECT; if ($w) { [void][BgCheck.Win]::GetWindowRect($w.Hwnd, [ref]$r) }; $r.B - $r.T
  }
  Popup $itemFile
  $normal = PopupHeight
  $n9 = LogCount
  $heights = foreach ($i in 1..7) {
    Send @("front $game", "item $waystone", "hotkey $($keys.item)"); Start-Sleep -Milliseconds (150 + 100 * $i)
    Send @("item $itemFile", "hotkey $($keys.price)"); Start-Sleep -Milliseconds 1800
    PopupHeight
  }
  $ignored = @(NewLog | Select-Object -Skip $n9 | Where-Object { $_ -match '\[fit\] ignored' }).Count
  Check 'price check after a map check: full size every time' (@($heights | Where-Object { [Math]::Abs($_ - $normal) -gt 2 }).Count -eq 0) "normal $normal; after a map check $($heights -join ','); '[fit] ignored' lines: $ignored"
  $n = LogCount
  Send @("front $game", "item $waystone", "hotkey $($keys.item)"); Start-Sleep -Milliseconds 1500
  Send @('rect popup .overflow-hidden.flex-1', 'rect popup .overflow-y-auto.flex-1')
  $hiddenLine = (WaitLog 'rect \.overflow-hidden\.flex-1: ' 3000 $n).Line
  $autoLine = (WaitLog 'rect \.overflow-y-auto\.flex-1: ' 3000 $n).Line
  Check 'map check: scrolls again once fitted' ($hiddenLine -match 'no such element' -and $autoLine -match ': -?\d') "$hiddenLine | $autoLine"
  PopupShot "$shotPrefix-map-check"
  if ($main) {
    Send @('click main [data-test=section-map-check]'); Start-Sleep -Milliseconds 800
    $p = Shot $main.Hwnd "$shotPrefix-settings-map-check"; Write-Host "  $p"
  }

  # 10. A full-height theme's price check is as tall as the game whether the popup was hidden before
  # it or still shown (PoE1 0.1.24: the text went to the page before the popup was shown, and the
  # page's one size request per item was lost or overwritten by the default size).
  if ($ee2Layout) {
    $gr = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetClientRect($gameWin.Hwnd, [ref]$gr); $gameHeight = $gr.B - $gr.T
    $n10 = LogCount
    $tall = foreach ($i in 1..8) {
      if ($i % 2) { Send @('click popup .ee2-titlebar-close'); Start-Sleep -Milliseconds 500 }
      $vis = [BgCheck.Win]::IsWindowVisible((Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1).Hwnd)
      Send @("front $game", "item $(if ($i % 3) { $itemFile } else { $bow })", "hotkey $($keys.price)"); Start-Sleep -Milliseconds 1500
      "$(if ($vis) { 'shown' } else { 'hidden' }):$(PopupHeight)"
    }
    $short = @($tall | Where-Object { [int]($_ -split ':')[1] -lt 0.9 * $gameHeight })
    $lost = @(NewLog | Select-Object -Skip $n10 | Where-Object { $_ -match '\[fit\] ignored a size while the popup is hidden' }).Count
    Check 'full-height price check: as tall as the game, popup hidden or shown before it' ($short.Count -eq 0 -and $lost -eq 0 -and @($tall -match '^hidden').Count -gt 0 -and @($tall -match '^shown').Count -gt 0) "game $gameHeight; before:height $($tall -join ','); sizes ignored while hidden: $lost"
  }

  # 11. A click on an empty spot beside the column closes the popup, as a click into the game there
  # would; a click on what stands there (related items, the rate limiting tab, the editor) does not
  # (PoE1 0.1.26: a plain spacer left of a centred column took the click). `press` clicks whatever a
  # real click at that point hits, and the log names it.
  if ($ee2Layout) {
    function PopupShown { [BgCheck.Win]::IsWindowVisible((Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1).Hwnd) }
    function Press([int]$X, [int]$Y) {
      $n = LogCount
      Send @("press popup $X $Y")
      $hit = ((WaitLog "\[test\] press $X ${Y}: " 3000 $n).Line -replace '^.*\[test\] press \S+ \S+: ', '')
      Start-Sleep -Milliseconds 400
      [pscustomobject]@{ Hit = $hit; Shown = (PopupShown) }
    }
    function Spots([string]$Name, [string]$Item, [string]$Side) {
      Popup $Item
      $box = Rect '.ee2-price-check'; $col = Rect '.ee2-column'; $rel = Rect '.ee2-related'
      if (-not $box -or -not $col) { Check "${Name}: popup drawn" $false "host $box column $col"; return }
      $xs = @()
      if ($col[0] - $box[0] -gt 20) { $xs += [int](($box[0] + $col[0]) / 2) }
      if ($box[2] - $col[2] -gt 20) { $xs += [int](($col[2] + $box[2]) / 2) }
      $sideOk = switch ($Side) { 'center' { $xs.Count -eq 2 } 'right' { $xs.Count -eq 1 -and $xs[0] -lt $col[0] } }
      Check "${Name}: the column stands $Side" $sideOk "window $($box -join ','); column $($col -join ','); related $($rel -join ',')"
      # Above the related items, below them, and lower still (above the rate limiting tab).
      $ys = if ($rel) { @(10, ($rel[3] + 20), [int](($rel[3] + $box[3]) / 2)) } else { @(10, [int]($box[1] + 0.75 * ($box[3] - $box[1]))) }
      $kept = foreach ($x in $xs) {
        foreach ($y in $ys) {
          if (-not (PopupShown)) { Popup $Item }
          $r = Press $x $y
          if ($r.Shown) { "($x,$y) $($r.Hit)" }
        }
      }
      Check "${Name}: a click on an empty spot beside the column closes it ($($xs.Count * $ys.Count) spots)" (@($kept).Count -eq 0) "kept open by: $($kept -join '; ')"
      # What stands beside the column keeps it open.
      if (-not (PopupShown)) { Popup $Item }
      $targets = @()
      if ($rel) { $targets += , @('related items', [int](($rel[0] + $rel[2]) / 2), [int]($rel[1] + 12)) }
      $tab = Rect '.ee2-rate-tab'
      if ($tab) { $targets += , @('rate limiting tab', [int](($tab[0] + $tab[2]) / 2), [int](($tab[1] + $tab[3]) / 2)) }
      $closed = foreach ($t in $targets) {
        if (-not (PopupShown)) { Popup $Item }
        $r = Press $t[1] $t[2]
        if (-not $r.Shown) { "$($t[0]) ($($r.Hit))" }
        # A second click on the tab closes its panel: the tab may have moved meanwhile.
        if ($t[0] -eq 'rate limiting tab' -and $r.Shown) {
          $tab2 = Rect '.ee2-rate-tab'
          $r2 = Press ([int](($tab2[0] + $tab2[2]) / 2)) ([int](($tab2[1] + $tab2[3]) / 2))
          if (-not $r2.Shown) { "rate limiting tab again (tab $($tab -join ',') -> $($tab2 -join ','); $($r2.Hit))" }
        }
      }
      Check "${Name}: a click on $(($targets | ForEach-Object { $_[0] }) -join ', ') keeps it open" ($targets.Count -gt 0 -and @($closed).Count -eq 0) "closed by: $($closed -join '; ')"
    }
    $splinter = Join-Path $root 'tests\fixtures\bg-check\breach-splinter.txt' # written by hand, not copied from the game: an item with related items (its set and what it drops)
    Spots 'centred price check' $splinter 'center'
    # The editor's popover, beside the column of a rare.
    Popup $bow
    Send @('click popup [data-test=editor-button]'); Start-Sleep -Milliseconds 800
    $ed = Rect '.ee2-editor.ee2-tippy'
    $r = if ($ed) { Press ([int](($ed[0] + $ed[2]) / 2)) ([int]($ed[1] + 20)) }
    Check 'centred price check: a click in the editor popover keeps it open' ($ed -and $r.Shown) "editor $($ed -join ','); hit $($r.Hit)"
    if ($main) {
      Send @('click main [data-test=section-overlay]'); Start-Sleep -Milliseconds 500
      Send @('click main [data-test=position-opposite-cursor]'); Start-Sleep -Milliseconds 800
      $wr = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetWindowRect($gameWin.Hwnd, [ref]$wr)
      Send @("cursor $([int](($wr.L + 3 * $wr.R) / 4)) $([int](($wr.T + $wr.B) / 2))")
      Spots 'price check on the right' $splinter 'right'
      Send @('click main [data-test=position-center]'); Start-Sleep -Milliseconds 500
    }
  }

  # 12. Layout in the interface language (PoE1 0.1.29: in uk the map check's mark columns ran
  # together and profile III was cut off; in ru the update banner's button did not fit one line).
  # The banner is shown by a test command, with no request to GitHub.
  if ($main) {
    $uiName = if ($Ui) { $Ui } else { 'default' }
    function Fits([string]$Selector) {
      $n = LogCount
      Send @("fits main $Selector")
      $line = (WaitLog ('\[test\] fits ' + [regex]::Escape($Selector) + ': ') 3000 $n).Line
      if ($line) { $line -replace '^.*?: ', '' } else { '<no answer>' }
    }
    Send @('click main [data-test=section-map-check]'); Start-Sleep -Milliseconds 1000
    $columns = Fits '[data-test^=map-column-]'
    Check "layout ($uiName): the map check's mark columns hold their names" ($columns -like 'ok 3') "$columns"
    $profiles = Fits '[data-test^=map-profile-]'
    Check "layout ($uiName): the map check's profile buttons I-III are all in view" ($profiles -like 'ok 3') "$profiles"
    # The map rolling regex buttons (stage 18): with the default marks of the game language (en: one
    # deadly, five warning), the first click adds the profile's entry to "Map rolling", named in the
    # interface language; the next click only updates its text. The settings file shows what was written.
    $regexButtons = Fits '[data-test^=regex-no-]'
    Check "layout ($uiName): the regex buttons hold their names" ($regexButtons -like 'ok 2') "$regexButtons"
    function RegexClick([string]$Button) {
      # The buttons wait for the game data: click until a result line shows.
      for ($i = 0; $i -lt 15; $i++) {
        Send @("click main [data-test=$Button]"); Start-Sleep -Milliseconds 700
        $n = LogCount
        Send @('text main [data-test=regex-result]')
        $line = (WaitLog '\[test\] text \[data-test=regex-result\]: ' 3000 $n).Line -replace '^.*regex-result\]: ', ''
        if ($line -and $line -ne 'no such element') { return $line }
      }
      '<no result>'
    }
    function RollingEntries { @(([IO.File]::ReadAllText($settingsFile) | ConvertFrom-Json).settings.stashSearch | Where-Object title -eq 'Map rolling' | ForEach-Object { $_.entries }) }
    $before = (RollingEntries).Count
    $deadly1 = RegexClick 'regex-no-deadly'
    $warn1 = RegexClick 'regex-no-warning'
    $deadly2 = RegexClick 'regex-no-deadly'
    $warn2 = RegexClick 'regex-no-warning'
    $n = LogCount
    Send @('text main [data-test=regex-missing]')
    $missing = (WaitLog '\[test\] text \[data-test=regex-missing\]: ' 3000 $n).Line -replace '^.*regex-missing\]: ', ''
    $added = @(RollingEntries | Select-Object -Skip $before)
    $names = ($added | ForEach-Object { $_.name }) -join ' / '
    $nameRe = if ($uiName -in 'uk', 'ru') { '^\S+ deadly 1 / \S+ warn-deadly 1$' } else { '^Non-deadly 1 / Non warn-deadly 1$' }
    Check "regex buttons ($uiName): two entries for profile 1, named in the interface language" ($added.Count -eq 2 -and $names -match $nameRe -and $names -notmatch $(if ($uiName -in 'uk', 'ru') { 'Non' } else { '^$' })) "before $before, added: $names"
    $codes = @($deadly1, $warn1) | ForEach-Object { if ($_ -match '("!.*")') { $Matches[1] } else { '' } }
    Check "regex buttons ($uiName): one deadly token, six with the warnings, as written" ($codes[0] -match '^"![^|]+"$' -and ($codes[1] -split '\|').Count -eq 6 -and $added[0].text -eq $codes[0] -and $added[1].text -eq $codes[1]) "$($codes -join ' ; ') | saved: $(($added | ForEach-Object { $_.text }) -join ' ; ')"
    Check "regex buttons ($uiName): the second click says updated, not added" ($codes[0] -and $codes[1] -and $deadly2 -ne $deadly1 -and $warn2 -ne $warn1 -and $deadly2.Contains($codes[0]) -and $warn2.Contains($codes[1])) "$deadly1 => $deadly2"
    Check "regex buttons ($uiName): no mark of the game language is left out" ($missing -eq 'no such element') "$missing"
    $regexRow = Fits '[data-test=regex-result] > span'
    Check "layout ($uiName): the regex result's label and length stay in view (the regex itself may be cut, with the whole of it in its title)" ($regexRow -like 'ok 2') "$regexRow"
    $p = Shot $main.Hwnd "$shotPrefix-ui-$uiName-map-check"; Write-Host "  $p"
    # The version row at its fullest: the portable dev build ("· portable") with an update found
    # (its "install it on the left" text).
    Send @('click main [data-test=section-about]'); Start-Sleep -Milliseconds 600
    $n = LogCount
    Send @('update main 0.9.9'); [void](WaitLog 'update banner for 0.9.9' 3000 $n); Start-Sleep -Milliseconds 400
    $versionRow = Fits 'oneline [data-test=version-row] > *'
    Check "layout ($uiName): the version row's parts each stay on one line" ($versionRow -like 'ok 4') "$versionRow"
    $p = Shot $main.Hwnd "$shotPrefix-ui-$uiName-about"; Write-Host "  $p"
    # The banner as an installed build's: its button has the longest text ("Install and restart").
    $n = LogCount
    Send @('update main 0.9.9 installed'); [void](WaitLog 'update banner for 0.9.9' 3000 $n); Start-Sleep -Milliseconds 400
    $title = Fits 'oneline [data-test=update-banner] > span > *'
    Check "layout ($uiName): the update banner's title and link each stay on one line" ($title -like 'ok 2') "$title"
    $button = Fits '[data-test=update-install]'
    Check "layout ($uiName): the update banner's button holds its text" ($button -like 'ok 1') "$button"
    $p = Shot $main.Hwnd "$shotPrefix-ui-$uiName-banner"; Write-Host "  $p"
  }

  # 13. Opening the sockets editor goes straight to its final picture (owner, 0.0.4: "the whole app
  # flashes, it changes size and position in a few milliseconds"). The page records every frame it
  # draws (`track`), the host every move of the popup (`[test] place`); lined up by time, what the
  # user sees at each moment is the page's last frame at the window's current place, clipped to the
  # window (a frame laid out for the old size stands at the new place until the page draws again).
  # EE2 layout: before the click one state; after it exactly one more, with the column where it was.
  function Flash([string]$Name, [string]$Item, [string]$Click) {
    Popup $Item
    $w = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
    $wr = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetWindowRect($w.Hwnd, [ref]$wr)
    $sels = if ($ee2Layout) { '.ee2-column;.ee2-editor.ee2-tippy' } else { 'body;[data-test=filters]' }
    $n = LogCount
    Send @("track popup 900 $sels"); Start-Sleep -Milliseconds 150
    Send @("click popup $Click")
    $line = (WaitLog '\[test\] track: ' 4000 $n).Line
    if (-not $line) { Check "${Name}: frames recorded" $false; return }
    $events = @(NewLog | Select-Object -Skip $n | ForEach-Object {
        if ($_ -match '\[test\] place (\d+) (-?\d+) (-?\d+) (\d+) (\d+)') {
          [pscustomobject]@{ T = [long]$Matches[1]; Win = @([int]$Matches[2], [int]$Matches[3], [int]$Matches[4], [int]$Matches[5]) } } })
    $events += @(($line -replace '^.*\[test\] track: ', '') -split ' \| ' | ForEach-Object {
        $parts = $_ -split ' '; [pscustomobject]@{ T = [long]$parts[0]; Client = $parts[1]; Boxes = $parts[2..($parts.Count - 1)] } })
    $win = @($wr.L, $wr.T, ($wr.R - $wr.L), ($wr.B - $wr.T)); $frame = $null; $states = @()
    foreach ($e in ($events | Sort-Object T)) {
      if ($e.Win) { $win = $e.Win } else { $frame = $e }
      if (-not $frame) { continue }
      $seen = foreach ($b in $frame.Boxes) {
        if ($b -eq '-') { '-'; continue }
        $s = if ($b.EndsWith('s')) { ' scroll' } else { '' }
        $v = $b.TrimEnd('s') -split ',' | ForEach-Object { [int]$_ }
        $l = [math]::Max($win[0], $win[0] + $v[0]); $t = [math]::Max($win[1], $win[1] + $v[1])
        $r = [math]::Min($win[0] + $win[2], $win[0] + $v[2]); $btm = [math]::Min($win[1] + $win[3], $win[1] + $v[3])
        if ($r -le $l -or $btm -le $t) { 'off' } else { "$l,$t,$r,$btm$s" }
      }
      $key = $seen -join ' '
      if (-not $states -or $states[-1].Key -ne $key) { $states += [pscustomobject]@{ Key = $key; T = $e.T; Win = ($win -join ',') } }
    }
    $t0 = $states[0].T
    $story = ($states | ForEach-Object { "+$($_.T - $t0) ms win $($_.Win): $($_.Key)" }) -join ' => '
    $moves = @($events | Where-Object { $_.Win }).Count
    $first = ($states[0].Key -split ' ')[0]; $last = ($states[-1].Key -split ' ')[0]
    $ok = $states.Count -eq 2 -and ($states[0].Key -split ' ')[1] -eq '-' -and $first -eq $last
    # Ours opens its list inline and the window grows to it downwards only (owner, 2026-11-29: keep
    # the top, stop at the game's bottom): the window's corner and the panel's top left never move,
    # and the list's scrollbar never shows only to go away again.
    if (-not $ee2Layout) {
      $corners = @(@($wr.L, $wr.T) -join ',') + @($events | Where-Object { $_.Win } | ForEach-Object { ($_.Win[0..1]) -join ',' })
      $panelCorners = @($states | ForEach-Object { (($_.Key -split ' ')[0] -split ',')[0..1] -join ',' })
      $scrolls = @($states | ForEach-Object { $_.Key -match ' scroll$' })
      $flicker = $false; for ($i = 1; $i -lt $scrolls.Count; $i++) { if ($scrolls[$i - 1] -and -not $scrolls[$i]) { $flicker = $true } }
      $ok = @($corners | Select-Object -Unique).Count -eq 1 -and @($panelCorners | Select-Object -Unique).Count -eq 1 -and -not $flicker
    }
    $what = if ($ee2Layout) { 'one step from closed to open' } else { 'grows downwards, no scrollbar flash' }
    Check "${Name}: $what (states $($states.Count), window moves $moves)" $ok $story
    PopupShot "$shotPrefix-editor-open-$($Name -replace '\W+', '-')"
  }
  $editorButton = if ($ee2Layout) { '[data-test=editor-button]' } else { '[data-test=editor-toggle]' }
  Flash 'sockets editor, centred' $bow $editorButton
  if ($main) {
    Send @('click main [data-test=section-overlay]'); Start-Sleep -Milliseconds 500
    Send @('click main [data-test=position-opposite-cursor]'); Start-Sleep -Milliseconds 800
    $wr = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetWindowRect($gameWin.Hwnd, [ref]$wr)
    Send @("cursor $([int](($wr.L + 3 * $wr.R) / 4)) $([int](($wr.T + $wr.B) / 2))")
    Flash 'sockets editor, on the right' $bow $editorButton
    Send @('click main [data-test=position-center]'); Start-Sleep -Milliseconds 500
  }

  # 14. The rune overlay: the hotkey turns it on (the window is built then) and off (destroyed); it
  # stands at the game's right edge, takes no clicks, hides with the game out of front and under the
  # popup; move mode shows it anyway, takes clicks and is taller; "Default place" puts it back.
  function RunesWin { Windows | Where-Object { $_.Title -like 'Price of Exile 2*runes' } | Select-Object -First 1 }
  function WinRect([IntPtr]$H) { $r = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetWindowRect($H, [ref]$r); $r }
  function ClickThrough([IntPtr]$H) { ([BgCheck.Win]::GetWindowLong($H, -20) -band 0x20) -ne 0 } # GWL_EXSTYLE, WS_EX_TRANSPARENT
  Send @("front $game", 'popup-hide', 'runes-place none'); Start-Sleep -Milliseconds 500
  Check 'runes: no overlay window before the hotkey' ($null -eq (RunesWin))
  $n = LogCount
  Send @("hotkey $($keys.runes)")
  $on = WaitLog 'Rune overlay on' 3000 $n
  Start-Sleep -Milliseconds 2500
  $rw = RunesWin
  Check 'runes: hotkey shows the overlay' ($null -ne $on -and $rw.Visible) "$($on.Line)"
  if ($rw) {
    $gr = WinRect $gameWin.Hwnd; $rr = WinRect $rw.Hwnd
    Check 'runes: at the right edge of the game' ($rr.R -le $gr.R -and $rr.L -gt ($gr.L + $gr.R) / 2 -and $rr.T -ge $gr.T -and $rr.B -le $gr.B) "game $($gr.L)..$($gr.R) x $($gr.T)..$($gr.B), runes $($rr.L)..$($rr.R) x $($rr.T)..$($rr.B)"
    Check 'runes: clicks pass through' (ClickThrough $rw.Hwnd)
    $n = LogCount
    Send @('text runes [data-test=rune-name]')
    $names = (WaitLog '\[test\] text \[data-test=rune-name\]: ' 3000 $n).Line
    Check 'runes: six runes in order' ($names -match 'Opulent \| Power \| Death \| Bond \| Rebirth \| Time$' -or $names -match 'Богатства \| Силы \| Смерти \| Связи \| Перерождения \| Времени$') "$names"
    $n = LogCount
    Send @('text runes [data-test=rune-skip]')
    $skipRow = (WaitLog '\[test\] text \[data-test=rune-skip\]: ' 3000 $n).Line
    Check 'runes: a last row says to skip Oath and any other rune' ($skipRow -match '(Oath|Клятвы) ') "$skipRow"
    $n = LogCount
    Send @('fits runes [data-test=runes] span')
    $fits = (WaitLog '\[test\] fits \[data-test=runes\] span: ' 3000 $n).Line
    Check 'runes: everything fits in the window' ($fits -match ': (yes|ok|true)') "$fits"
    $n = LogCount
    Send @('rect runes [data-slot=fallback]')
    $hatch = (WaitLog '\[test\] rect \[data-slot=fallback\]: ' 3000 $n).Line
    Check 'runes: one fallback place, hatched (Opulent last)' ($hatch -match ': \d+ \d+ \d+ \d+$') "$hatch"
    $p = Shot $rw.Hwnd "$shotPrefix-runes"; Write-Host "  $p"
    Send @('front none'); Start-Sleep -Milliseconds 600
    $hiddenAway = -not [BgCheck.Win]::IsWindowVisible($rw.Hwnd)
    Send @("front $game"); Start-Sleep -Milliseconds 600
    Check 'runes: hidden while the game is not in front, back with it' ($hiddenAway -and [BgCheck.Win]::IsWindowVisible($rw.Hwnd)) "hidden away: $hiddenAway"
    # Centred price check: the overlay at the right edge stays; dragged under the popup, it hides.
    Send @("item $itemFile", "hotkey $($keys.price)"); Start-Sleep -Milliseconds 1800
    $popupWin = Windows | Where-Object { $_.Title -like 'Price of Exile 2*popup' } | Select-Object -First 1
    $pr = WinRect $popupWin.Hwnd; $gr = WinRect $gameWin.Hwnd; $rr = WinRect $rw.Hwnd
    # The popup window (with the transparent room beside the column) may reach the right edge in
    # a small game: then the overlay must hide, else stay.
    $overlap = $pr.L -lt $rr.R -and $rr.L -lt $pr.R -and $pr.T -lt $rr.B -and $rr.T -lt $pr.B
    $besideOk = [BgCheck.Win]::IsWindowVisible($rw.Hwnd) -eq (-not $overlap)
    $cx = (($pr.L + $pr.R) / 2 - $gr.L) / ($gr.R - $gr.L); $cy = (($pr.T + $pr.B) / 2 - $gr.T) / ($gr.B - $gr.T)
    Send @("runes-place $([math]::Round($cx - 0.05, 3).ToString([Globalization.CultureInfo]::InvariantCulture)) $([math]::Round($cy - 0.05, 3).ToString([Globalization.CultureInfo]::InvariantCulture))"); Start-Sleep -Milliseconds 600
    $underHidden = -not [BgCheck.Win]::IsWindowVisible($rw.Hwnd)
    Send @('popup-hide'); Start-Sleep -Milliseconds 600
    Check 'runes: hides exactly while the popup covers it, back when it closes' ($besideOk -and $underHidden -and [BgCheck.Win]::IsWindowVisible($rw.Hwnd)) "popup $($pr.L)..$($pr.R), overlap at the default place: $overlap, as expected: $besideOk, under hidden: $underHidden"
    # Move mode from the settings: shown with the settings in front, takes clicks, taller.
    $h0 = (WinRect $rw.Hwnd).B - (WinRect $rw.Hwnd).T
    Send @('front none', 'click main [data-test=section-overlay]'); Start-Sleep -Milliseconds 500
    Send @('click main [data-test=runes-move]'); Start-Sleep -Milliseconds 900
    $h1 = (WinRect $rw.Hwnd).B - (WinRect $rw.Hwnd).T
    Check 'runes: move mode shows it, takes clicks, taller' ([BgCheck.Win]::IsWindowVisible($rw.Hwnd) -and -not (ClickThrough $rw.Hwnd) -and $h1 -gt $h0) "height $h0 -> $h1"
    $p = Shot $rw.Hwnd "$shotPrefix-runes-move"; Write-Host "  $p"
    Send @('click runes [data-test=runes-reset]'); Start-Sleep -Milliseconds 700
    $rr = WinRect $rw.Hwnd; $gr = WinRect $gameWin.Hwnd
    $saved = ([IO.File]::ReadAllText($settingsFile) | ConvertFrom-Json).settings.runes
    Check 'runes: Default place puts it back at the right edge' ($rr.L -gt ($gr.L + $gr.R) / 2 -and $null -eq $saved.position) "runes $($rr.L)..$($rr.R), saved $($saved | ConvertTo-Json -Compress)"
    Send @('click runes [data-test=runes-done]'); Start-Sleep -Milliseconds 700
    Check 'runes: Done leaves move mode, hidden with the game out of front' ((ClickThrough $rw.Hwnd) -and -not [BgCheck.Win]::IsWindowVisible($rw.Hwnd))
    Send @("front $game"); Start-Sleep -Milliseconds 400
    $n = LogCount
    Send @("hotkey $($keys.runes)")
    $off = WaitLog 'Rune overlay off' 3000 $n
    Start-Sleep -Milliseconds 800
    Check 'runes: hotkey again destroys the window' ($null -ne $off -and $null -eq (RunesWin)) "$($off.Line)"
  }

  # 15. The price reader: a picture of the Runeshape Combinations panel (drawn here, standing for the
  # game window) goes through the Windows OCR; the popup page matches the rows to items and the
  # reader window shows a label beside each, right of the panel; the hotkey again hides it.
  $panel = Join-Path $work 'reader-panel.png'
  $gr = WinRect $gameWin.Hwnd; $gcr = New-Object BgCheck.Win+RECT; [void][BgCheck.Win]::GetClientRect($gameWin.Hwnd, [ref]$gcr)
  $pw = $gcr.R; $ph = $gcr.B
  $bmp = New-Object Drawing.Bitmap $pw, $ph; $g = [Drawing.Graphics]::FromImage($bmp)
  $g.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAlias
  $g.Clear([Drawing.Color]::FromArgb(24, 22, 20))
  $g.FillRectangle((New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(205, 190, 160))), [int](0.04 * $ph), [int](0.1 * $ph), [int](0.5 * $ph), [int](0.55 * $ph))
  $font = New-Object Drawing.Font 'Georgia', ([single](0.019 * $ph)); $ink = New-Object Drawing.SolidBrush ([Drawing.Color]::FromArgb(40, 30, 20))
  $right = New-Object Drawing.StringFormat; $right.Alignment = [Drawing.StringAlignment]::Far
  $rowsDrawn = @("3x Gemcutter's Prism", '2x Orb of Augmentation', "1x Lesser Jeweller's Orb", 'Uncut Spirit Gem')
  for ($i = 0; $i -lt $rowsDrawn.Count; $i++) {
    $g.DrawString($rowsDrawn[$i], $font, $ink, (New-Object Drawing.RectangleF ([single](0.06 * $ph)), ([single]((0.14 + 0.05 * $i) * $ph)), ([single](0.46 * $ph)), ([single](0.04 * $ph))), $right)
  }
  $g.Dispose(); $bmp.Save($panel, [Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
  function ReaderWin { Windows | Where-Object { $_.Title -like 'Price of Exile 2*price reader' } | Select-Object -First 1 }
  Send @("front $game", 'popup-hide', "reader-image $panel"); Start-Sleep -Milliseconds 400
  $n = LogCount
  Send @("hotkey $($keys.reader)")
  $read = WaitLog 'Price reader: \d+ lines read' 8000 $n
  $rows = WaitLog '\[test\] reader rows: ' 8000 $n
  Start-Sleep -Milliseconds 2500
  $rd = ReaderWin
  Check 'reader: OCR reads the panel picture' ($null -ne $read) "$($read.Line)"
  Check 'reader: the four rows matched to items' ($rows.Line -match "3x Gemcutter's Prism \| 2x Orb of Augmentation \| 1x Lesser Jeweller's Orb \| 1x Uncut Spirit Gem$") "$($rows.Line)"
  Check 'reader: prices shown right of the panel, click-through' ($rd.Visible -and (ClickThrough $rd.Hwnd) -and (WinRect $rd.Hwnd).L -ge $gr.L + [int](0.5 * $ph)) "window $((WinRect $rd.Hwnd).L)..$((WinRect $rd.Hwnd).R)"
  if ($rd) {
    $n = LogCount
    Send @('text reader [data-test=reader-label]')
    $labels = (WaitLog '\[test\] text \[data-test=reader-label\]: ' 3000 $n).Line
    Check 'reader: one label per row' (@(($labels -split ': ', 2)[1] -split ' \| ').Count -eq 4) "$labels"
    $p = Shot $rd.Hwnd "$shotPrefix-reader"; Write-Host "  $p"
    $n = LogCount
    Send @("hotkey $($keys.reader)")
    $hid = WaitLog 'Price reader: hidden' 3000 $n
    Start-Sleep -Milliseconds 400
    Check 'reader: the hotkey again hides the prices' ($null -ne $hid -and -not [BgCheck.Win]::IsWindowVisible($rd.Hwnd))
  }

  # The user may switch windows meanwhile: what matters is that none of ours came to the front.
  $front = [BgCheck.Win]::GetForegroundWindow(); $frontPid = 0; [void][BgCheck.Win]::GetWindowThreadProcessId($front, [ref]$frontPid)
  Check 'no window of the test came to the front of the user' (-not ($procs | Where-Object { $_.Id -eq $frontPid })) "front pid $frontPid"
}
finally {
  foreach ($p in $procs) { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
  Start-Sleep -Milliseconds 500
  if ($null -ne $backup) { [IO.File]::WriteAllText($settingsFile, $backup) } else { Remove-Item $settingsFile -ErrorAction SilentlyContinue }
  $left = @($procs | Where-Object { -not $_.HasExited })
  $free = [BgCheck.Win]::RegisterHotKey([IntPtr]::Zero, 9, $MODS, $F20); if ($free) { [void][BgCheck.Win]::UnregisterHotKey([IntPtr]::Zero, 9) }
  Check 'cleanup: no processes left, test hotkey free, settings restored' ($left.Count -eq 0 -and $free) "left: $($left.Count)"
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
$failedChecks = @($results | Where-Object { -not $_.Ok }).Count
Write-Host "`n$($results.Count - $failedChecks)/$($results.Count) passed; screenshots in $Out"
exit [int]($failedChecks -gt 0)
