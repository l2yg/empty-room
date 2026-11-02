$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Wait-MediaOperation($operation, [Type] $resultType) {
    $adapter = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.IsGenericType -and $_.GetParameters()[0].ParameterType.GetGenericTypeDefinition().FullName -eq 'Windows.Foundation.IAsyncOperation`1'
    } | Select-Object -First 1
    if ($null -eq $adapter) { throw 'async adapter unavailable' }
    $task = $adapter.MakeGenericMethod($resultType).Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
}

function Wait-MediaProgress($operation) {
    $adapter = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.IsGenericType -and $_.GetParameters()[0].ParameterType.GetGenericTypeDefinition().FullName -eq 'Windows.Foundation.IAsyncActionWithProgress`1'
    } | Select-Object -First 1
    if ($null -eq $adapter) { throw 'progress adapter unavailable' }
    $task = $adapter.MakeGenericMethod([double]).Invoke($null, @($operation))
    $task.GetAwaiter().GetResult()
}

try {
    $packet = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($packet.action -notin @('inspect', 'trim') -or -not [IO.Path]::IsPathRooted($packet.input)) { throw 'invalid request' }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $fileType = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
    $propertiesType = [Windows.Storage.FileProperties.VideoProperties, Windows.Storage, ContentType=WindowsRuntime]
    $transcoderType = [Windows.Media.Transcoding.MediaTranscoder, Windows.Media, ContentType=WindowsRuntime]
    $prepareType = [Windows.Media.Transcoding.PrepareTranscodeResult, Windows.Media, ContentType=WindowsRuntime]
    $profileType = [Windows.Media.MediaProperties.MediaEncodingProfile, Windows.Media, ContentType=WindowsRuntime]
    $qualityType = [Windows.Media.MediaProperties.VideoEncodingQuality, Windows.Media, ContentType=WindowsRuntime]
    $inputFile = Wait-MediaOperation ($fileType::GetFileFromPathAsync($packet.input)) $fileType
    $properties = Wait-MediaOperation ($inputFile.Properties.GetVideoPropertiesAsync()) $propertiesType
    $duration = $properties.Duration.TotalSeconds
    if ($duration -le 0 -or $duration -gt 3600 -or $properties.Width -lt 1 -or $properties.Height -lt 1) { throw 'unsupported video dimensions or duration' }
    if ($packet.action -eq 'inspect') {
        @{ ok = $true; duration = $duration; width = $properties.Width; height = $properties.Height; bitrate = $properties.Bitrate } | ConvertTo-Json -Compress
        exit 0
    }
    if (-not [IO.Path]::IsPathRooted($packet.output) -or [IO.Path]::GetExtension($packet.output) -ne '.mp4' -or [IO.Path]::GetFullPath($packet.input) -eq [IO.Path]::GetFullPath($packet.output)) { throw 'invalid output' }
    if (-not (Test-Path -LiteralPath $packet.output -PathType Leaf) -or (Get-Item -LiteralPath $packet.output).Length -ne 0) { throw 'output must be an empty staging file' }
    if ($packet.start -lt 0 -or $packet.end -le $packet.start -or $packet.end -gt $duration -or $packet.quality -notin @('hd720p', 'hd1080p')) { throw 'invalid trim' }
    $outputFile = Wait-MediaOperation ($fileType::GetFileFromPathAsync($packet.output)) $fileType
    $profile = $profileType::CreateMp4([Enum]::Parse($qualityType, $packet.quality, $true))
    $transcoder = [Activator]::CreateInstance($transcoderType)
    $transcoder.TrimStartTime = [TimeSpan]::FromSeconds($packet.start)
    $transcoder.TrimStopTime = [TimeSpan]::FromSeconds($packet.end)
    $prepared = Wait-MediaOperation ($transcoder.PrepareFileTranscodeAsync($inputFile, $outputFile, $profile)) $prepareType
    if (-not $prepared.CanTranscode) { throw 'codec unavailable' }
    Wait-MediaProgress ($prepared.TranscodeAsync())
    @{ ok = $true; duration = $packet.end - $packet.start; quality = $packet.quality } | ConvertTo-Json -Compress
    exit 0
} catch {
    @{ ok = $false; error = 'Windows 미디어 구성 요소로 영상을 처리하지 못했습니다. 지원 코덱과 선택 구간을 확인해주세요.' } | ConvertTo-Json -Compress
    exit 1
}
