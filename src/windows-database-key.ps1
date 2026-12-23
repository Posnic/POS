# Secrets travel through stdin/stdout pipes, never command arguments or logs.
$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
  Add-Type -AssemblyName System.Security
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  $file = [IO.Path]::GetFullPath([string]$request.file)
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $system = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
  $entropy = [Text.Encoding]::UTF8.GetBytes('Posnic/local-database-key/v1')
  function Assert-PrivateFile([string]$target) {
    $item = Get-Item -LiteralPath $target -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked key file refused' }
    $acl = Get-Acl -LiteralPath $target
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or -not $acl.AreAccessRulesProtected) { throw 'Key owner or inheritance mismatch' }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $ownerAllowed = $false
    foreach ($rule in $rules) {
      if ($rule.IsInherited -or $rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or $rule.IdentityReference.Value -notin @($sid.Value, $system.Value)) { throw 'Key permissions are too broad' }
      if ($rule.IdentityReference.Value -eq $sid.Value) { $ownerAllowed = $true }
    }
    if (-not $ownerAllowed) { throw 'Key owner lacks access' }
  }
  function Read-Key([string]$target) {
    Assert-PrivateFile $target
    $record = [IO.File]::ReadAllText($target) | ConvertFrom-Json
    if ($record.v -ne 1 -or $record.scheme -ne 'windows-machine-dpapi' -or $record.ownerSid -ne $sid.Value) { throw 'Unsupported key record' }
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($record.value), $entropy, [Security.Cryptography.DataProtectionScope]::LocalMachine)
    $key = [Text.Encoding]::UTF8.GetString($bytes)
    if ($key -notmatch '^[a-f0-9]{64}$') { throw 'Invalid key' }
    return $key
  }
  if ($request.action -eq 'read') {
    [Console]::Out.Write((@{ key = (Read-Key $file) } | ConvertTo-Json -Compress))
  } elseif ($request.action -eq 'create') {
    if ([IO.File]::Exists($file)) { throw 'Never overwrite an existing protected key' }
    $key = [string]$request.key
    if ($key -notmatch '^[a-f0-9]{64}$') { throw 'Invalid key' }
    $protected = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($key), $entropy, [Security.Cryptography.DataProtectionScope]::LocalMachine)
    $record = @{ v = 1; scheme = 'windows-machine-dpapi'; ownerSid = $sid.Value; value = [Convert]::ToBase64String($protected) } | ConvertTo-Json -Compress
    $temporary = $file + '.' + [Guid]::NewGuid().ToString() + '.tmp'
    $security = New-Object Security.AccessControl.FileSecurity
    $security.SetOwner($sid)
    $security.SetAccessRuleProtection($true, $false)
    foreach ($identity in @($sid, $system)) {
      $security.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity, [Security.AccessControl.FileSystemRights]::FullControl, [Security.AccessControl.AccessControlType]::Allow)))
    }
    # Windows PowerShell/.NET Framework constructor applies the ACL at creation;
    # no interval exists with an inherited, more permissive key-file ACL.
    $stream = New-Object IO.FileStream($temporary, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough, $security)
    try { $bytes = [Text.Encoding]::UTF8.GetBytes($record); $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
    if ((Read-Key $temporary) -cne $key) { throw 'Key verification failed' }
    [IO.File]::Move($temporary, $file)
    [Console]::Out.Write('{"ok":true}')
  } else { throw 'Unsupported key operation' }
} catch {
  # Do not forward exception details which can include input or local secrets.
  [Console]::Error.Write('Windows database-key protection failed.')
  exit 1
}
