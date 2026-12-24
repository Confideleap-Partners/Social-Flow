<#
ZD-SF-04 items #2/#7: runs zd204-sf04-live-check.cjs against the already-built
candidate image zd204-sf04-candidate:ed8e0b2a, using:
  - a disposable PostgreSQL container (removed at the end, success or failure)
  - the isolated prefix __programme204-tests__/sf04/ on the real R2 bucket
Secrets are only prompted for, held in memory for this process, and unset in
the finally block. Nothing is printed or written to disk.

The four zd204-sf04-*.cjs script files are mounted read-only from this checkout
over the image's baked-in copies, so fixes made after the ed8e0b2a image was
built (the Organization-fk fix, the cleanup fix) take effect without a rebuild.
Use plain drive-letter paths (C:/...) for -v, not $PWD/POSIX-style paths -- on
this host those silently mounted a stale cached copy instead of erroring.

Run from repo root: testing/p23-postiz-clean
#>

$ErrorActionPreference = 'Stop'
$ScriptsDir = ($PSScriptRoot -replace '\\', '/')

$checkExitCode = 1
$ContainerName = "zd204-sf04-pg-$([guid]::NewGuid().ToString('N').Substring(0,8))"
$PgPort = 55432
$PgPassword = [guid]::NewGuid().ToString('N')

function Read-Hidden($prompt) {
    $secure = Read-Host -Prompt $prompt -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

try {
    $env:CLOUDFLARE_ACCOUNT_ID      = Read-Hidden 'CLOUDFLARE_ACCOUNT_ID'
    $env:CLOUDFLARE_ACCESS_KEY      = Read-Hidden 'CLOUDFLARE_ACCESS_KEY'
    $env:CLOUDFLARE_SECRET_ACCESS_KEY = Read-Hidden 'CLOUDFLARE_SECRET_ACCESS_KEY'
    $env:CLOUDFLARE_REGION          = Read-Hidden 'CLOUDFLARE_REGION (e.g. auto)'
    $env:CLOUDFLARE_BUCKETNAME      = Read-Hidden 'CLOUDFLARE_BUCKETNAME'
    $env:CLOUDFLARE_BUCKET_URL      = Read-Hidden 'CLOUDFLARE_BUCKET_URL'

    foreach ($name in 'CLOUDFLARE_ACCOUNT_ID','CLOUDFLARE_ACCESS_KEY','CLOUDFLARE_SECRET_ACCESS_KEY','CLOUDFLARE_BUCKETNAME','CLOUDFLARE_BUCKET_URL') {
        if ([string]::IsNullOrWhiteSpace((Get-Item "env:$name").Value)) {
            throw "$name must not be empty"
        }
    }
    if ([string]::IsNullOrWhiteSpace($env:CLOUDFLARE_REGION)) { $env:CLOUDFLARE_REGION = 'auto' }

    Write-Host "Starting disposable PostgreSQL ($ContainerName)..."
    docker run -d --name $ContainerName `
        -e POSTGRES_PASSWORD=$PgPassword `
        -e POSTGRES_DB=zd204_sf04_test `
        -p "${PgPort}:5432" `
        postgres:16-alpine | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "docker run failed to start the PostgreSQL container (exit $LASTEXITCODE)" }

    Write-Host "Waiting for PostgreSQL to accept connections..."
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        docker exec $ContainerName pg_isready -U postgres 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) { throw 'PostgreSQL container did not become ready in time' }

    $env:ZD204_TEST_DATABASE_URL = "postgresql://postgres:$PgPassword@host.docker.internal:${PgPort}/zd204_sf04_test?schema=public"

    # The candidate image's Dockerfile does "COPY . /app; pnpm install; pnpm run build" at
    # WORKDIR /app, so node_modules and the generated Prisma client live inside the image at
    # /app. Bind-mounting the host checkout over /app (or any path used as -w) would shadow
    # that built, installed tree with the host's raw, un-built source -- there is no
    # node_modules there on the host, so npx/node would fail to resolve dependencies. Run
    # against the image's own /app as-is; nothing from the host is mounted.
    $env:DATABASE_URL = $env:ZD204_TEST_DATABASE_URL
    Write-Host 'Applying schema to the isolated test database...'
    docker run --rm `
        --add-host=host.docker.internal:host-gateway `
        -e DATABASE_URL `
        zd204-sf04-candidate:ed8e0b2a `
        npx prisma@6.5.0 db push --accept-data-loss --schema ./libraries/nestjs-libraries/src/database/prisma/schema.prisma
    if ($LASTEXITCODE -ne 0) { throw 'prisma db push against the isolated test DB failed' }
    Remove-Item env:DATABASE_URL -ErrorAction SilentlyContinue

    $env:ZD204_ORG_ID      = [guid]::NewGuid().ToString()
    $env:ZD204_KEY_SEED     = [guid]::NewGuid().ToString()
    $env:ZD204_NAME_PREFIX = '__programme204-tests__/sf04/'

    Write-Host 'Running zd204-sf04-live-check.cjs against candidate ed8e0b2a...'
    docker run --rm `
        --add-host=host.docker.internal:host-gateway `
        -e CLOUDFLARE_ACCOUNT_ID `
        -e CLOUDFLARE_ACCESS_KEY `
        -e CLOUDFLARE_SECRET_ACCESS_KEY `
        -e CLOUDFLARE_REGION `
        -e CLOUDFLARE_BUCKETNAME `
        -e CLOUDFLARE_BUCKET_URL `
        -e ZD204_TEST_DATABASE_URL `
        -e ZD204_ORG_ID `
        -e ZD204_KEY_SEED `
        -e ZD204_NAME_PREFIX `
        -v "${ScriptsDir}/zd204-sf04-live-check.cjs:/app/scripts/zd204-sf04-live-check.cjs:ro" `
        -v "${ScriptsDir}/zd204-sf04-live-worker.cjs:/app/scripts/zd204-sf04-live-worker.cjs:ro" `
        -v "${ScriptsDir}/zd204-sf04-client.cjs:/app/scripts/zd204-sf04-client.cjs:ro" `
        -v "${ScriptsDir}/zd204-sf04-fake-s3.cjs:/app/scripts/zd204-sf04-fake-s3.cjs:ro" `
        zd204-sf04-candidate:ed8e0b2a `
        node scripts/zd204-sf04-live-check.cjs
    $checkExitCode = $LASTEXITCODE
    if ($checkExitCode -eq 0) {
        Write-Host 'RESULT: zd204-sf04-live-check.cjs PASSED' -ForegroundColor Green
    } else {
        Write-Host "RESULT: zd204-sf04-live-check.cjs FAILED (exit $checkExitCode)" -ForegroundColor Red
    }
}
finally {
    Write-Host 'Cleaning up...'
    docker rm -f $ContainerName 2>$null | Out-Null
    foreach ($name in 'CLOUDFLARE_ACCOUNT_ID','CLOUDFLARE_ACCESS_KEY','CLOUDFLARE_SECRET_ACCESS_KEY','CLOUDFLARE_REGION','CLOUDFLARE_BUCKETNAME','CLOUDFLARE_BUCKET_URL','ZD204_TEST_DATABASE_URL','ZD204_ORG_ID','ZD204_KEY_SEED','ZD204_NAME_PREFIX') {
        Remove-Item "env:$name" -ErrorAction SilentlyContinue
    }
}

exit $checkExitCode
