param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -LiteralPath $Path
[pscustomobject]@{
  status = [string]$signature.Status
  subject = [string]$signature.SignerCertificate.Subject
  thumbprint = [string]$signature.SignerCertificate.Thumbprint
} | ConvertTo-Json -Compress
