$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$RbacManifest = Join-Path $RepoRoot 'infrastructure\kubernetes\opspilot-platform\worker-rbac.yaml'
$OutDir = Join-Path $RepoRoot '.opspilot'
$OutKubeconfig = Join-Path $OutDir 'kubeconfig'
$Context = if ($env:KUBE_CONTEXT) { $env:KUBE_CONTEXT } else { 'docker-desktop' }
$Namespace = 'opspilot'
$ServiceAccount = 'opspilot-worker'

Write-Host "Applying least-privilege RBAC from $RbacManifest to context '$Context'..."
kubectl --context $Context apply -f $RbacManifest
if ($LASTEXITCODE -ne 0) { throw "Failed to apply worker RBAC manifest." }

$ServerUrl = (kubectl --context $Context config view --minify -o jsonpath='{.clusters[0].cluster.server}').Trim()
$CaData = (kubectl --context $Context config view --minify --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}').Trim()

if (-not $ServerUrl -or -not $CaData) {
    throw "Could not extract cluster server URL or certificate-authority-data from context '$Context'."
}

$WorkerServerUrl = $ServerUrl -replace 'https://(127\.0\.0\.1|localhost):', 'https://host.docker.internal:'

Write-Host "Minting ServiceAccount token for $Namespace/$ServiceAccount..."
$Token = (kubectl --context $Context create token $ServiceAccount -n $Namespace --duration=8760h).Trim()
if ($LASTEXITCODE -ne 0 -or -not $Token) {
    throw "Failed to create ServiceAccount token for $Namespace/$ServiceAccount."
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$KubeconfigYaml = @"
apiVersion: v1
kind: Config
clusters:
  - name: docker-desktop
    cluster:
      certificate-authority-data: $CaData
      server: $WorkerServerUrl
      tls-server-name: desktop-control-plane
contexts:
  - name: opspilot-worker
    context:
      cluster: docker-desktop
      namespace: $Namespace
      user: $ServiceAccount
current-context: opspilot-worker
users:
  - name: $ServiceAccount
    user:
      token: $Token
"@

[System.IO.File]::WriteAllText($OutKubeconfig, $KubeconfigYaml, (New-Object System.Text.UTF8Encoding $false))
Write-Host "Wrote least-privilege worker kubeconfig (TLS verified, no admin certs) to $OutKubeconfig"
