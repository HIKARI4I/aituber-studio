param([string]$Zip,[string]$OutputFolder,[string]$SigningKey)
$ErrorActionPreference="Stop"
Add-Type -AssemblyName System.Security
$rsa=[System.Security.Cryptography.RSACryptoServiceProvider]::new(2048,[System.Security.Cryptography.CspParameters]::new(24))
$rsa.PersistKeyInCsp=$false
$public=Join-Path $PSScriptRoot 'update-public.xml'
if(Test-Path -LiteralPath $SigningKey){
 $rsa.FromXmlString(([IO.File]::ReadAllText($SigningKey) | ConvertTo-SecureString | ForEach-Object { [System.Net.NetworkCredential]::new("",$_).Password }))
}else{
 if(Test-Path $public){throw 'Existing signing key required'}
 $rsa.ToXmlString($true) | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $SigningKey -Encoding ascii -NoNewline
 [IO.File]::WriteAllText($public,$rsa.ToXmlString($false))
}
if($rsa.ToXmlString($false) -ne [IO.File]::ReadAllText($public)){throw 'Incorrect signing key'}
if(!$Zip){return}
$payload=Join-Path $OutputFolder 'AITuber-Studio.aitupdate'
$setup=Join-Path $OutputFolder 'AITuber-Studio-Setup.exe'
$bytes=[IO.File]::ReadAllBytes($Zip)
$sig=$rsa.SignData($bytes,'SHA256')
$stream=[IO.File]::Create($payload)
try{$stream.Write($sig,0,$sig.Length);$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:Microsoft.CSharp.dll "/resource:$public,release.pub" "/resource:$payload,payload" "/out:$setup" "$PSScriptRoot\Installer.cs"
if($LASTEXITCODE){throw 'Build failed'}
