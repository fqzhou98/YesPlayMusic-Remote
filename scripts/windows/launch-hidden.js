// This launcher runs in Windows Script Host. The scheduler tracks it until Node exits.
if (WScript.Arguments.length !== 2) WScript.Quit(1);

var shell = new ActiveXObject('WScript.Shell');
var command = '"' + WScript.Arguments.Item(0) + '" "' + WScript.Arguments.Item(1) + '"';
try {
  shell.Environment('PROCESS').Item('YPM_REMOTE_MONITOR_PARENT') = '1';
  WScript.Quit(shell.Run(command, 0, true));
} catch (error) {
  WScript.Quit(1);
}
