$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$speechEngine = $null
$speechMemory = $null
try {
    $requestPacket = [Console]::In.ReadToEnd() | ConvertFrom-Json
    Add-Type -AssemblyName System.Speech
    $recognizerList = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers())
    if ($requestPacket.action -eq 'status') {
        $languages = @($recognizerList | ForEach-Object { @{ culture = $_.Culture.Name; label = $_.Culture.DisplayName } } | Sort-Object -Property culture -Unique)
        @{ ok = $true; languages = $languages } | ConvertTo-Json -Depth 4 -Compress
        exit 0
    }
    $recognizerInfo = $recognizerList | Where-Object { $_.Culture.Name -eq $requestPacket.culture } | Select-Object -First 1
    if ($requestPacket.action -ne 'transcribe' -or $null -eq $recognizerInfo) { throw 'unsupported' }
    $speechBytes = [Convert]::FromBase64String($requestPacket.audio)
    if ($speechBytes.Length -eq 0 -or $speechBytes.Length -gt 3840000 -or ($speechBytes.Length % 2) -ne 0) { throw 'invalid audio' }
    $speechMemory = [IO.MemoryStream]::new($speechBytes, $false)
    $speechEngine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($recognizerInfo.Id)
    $speechEngine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $speechFormat = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    $speechEngine.SetInputToAudioStream($speechMemory, $speechFormat)
    $null = Register-ObjectEvent -InputObject $speechEngine -EventName SpeechRecognized -SourceIdentifier 'speech-result'
    $null = Register-ObjectEvent -InputObject $speechEngine -EventName RecognizeCompleted -SourceIdentifier 'speech-complete'
    $speechParts = [Collections.Generic.List[string]]::new()
    $speechClock = [Diagnostics.Stopwatch]::StartNew()
    $speechDone = $false
    $speechEngine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
    while (-not $speechDone -and $speechClock.Elapsed.TotalSeconds -lt 125) {
        $null = Wait-Event -Timeout 1
        foreach ($eventRecord in @(Get-Event)) {
            if ($eventRecord.SourceIdentifier -eq 'speech-result') {
                $speechText = $eventRecord.SourceEventArgs.Result.Text
                if ($speechText) { $speechParts.Add($speechText) }
                if (($speechParts -join ' ').Length -gt 20000) { throw 'text limit' }
            }
            if ($eventRecord.SourceIdentifier -eq 'speech-complete') {
                if ($eventRecord.SourceEventArgs.Error -or $eventRecord.SourceEventArgs.Cancelled) { throw 'recognition failed' }
                $speechDone = $true
            }
            Remove-Event -EventIdentifier $eventRecord.EventIdentifier
        }
    }
    if (-not $speechDone) { throw 'recognition timeout' }
    @{ ok = $true; text = ($speechParts -join ' '); culture = $requestPacket.culture } | ConvertTo-Json -Compress
} catch {
    @{ ok = $false; error = 'Windows 음성 인식을 완료하지 못했습니다. 설치된 인식 언어와 녹음을 확인해주세요.' } | ConvertTo-Json -Compress
} finally {
    Unregister-Event -SourceIdentifier 'speech-result' -ErrorAction SilentlyContinue
    Unregister-Event -SourceIdentifier 'speech-complete' -ErrorAction SilentlyContinue
    if ($null -ne $speechEngine) { $speechEngine.Dispose() }
    if ($null -ne $speechMemory) { $speechMemory.Dispose() }
}
