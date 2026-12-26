; Lets extra tills on the shop network reach the Main PC.
!macro customInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="POS Till server"'
  nsExec::Exec 'netsh advfirewall firewall add rule name="POS Till server" dir=in action=allow protocol=TCP localport=4000 remoteip=localsubnet'
!macroend
!macro customUnInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="POS Till server"'
!macroend
