$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($op, $type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $t.Wait(-1) | Out-Null
  $t.Result
}
[Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime] | Out-Null
[System.IO.WindowsRuntimeStreamExtensions] | Out-Null

$jobs = Get-Content -Raw -Encoding UTF8 $args[0] | ConvertFrom-Json
$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$all = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices

$i = 0
foreach ($j in $jobs) {
  $i++
  $v = $all | Where-Object { $_.DisplayName -like "*$($j.voice)*" } | Select-Object -First 1
  if (-not $v) { Write-Output "missing voice $($j.voice)"; continue }
  $synth.Voice = $v
  $safe = [System.Security.SecurityElement]::Escape([string]$j.text)
  $ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><prosody rate='$($j.rate)' pitch='$($j.pitch)'>$safe</prosody></speak>"
  try {
    $stream = Await ($synth.SynthesizeSsmlToStreamAsync($ssml)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
    $net = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
    $fs = [System.IO.File]::Create([string]$j.out)
    $net.CopyTo($fs)
    $fs.Close(); $net.Close(); $stream.Dispose()
  } catch {
    Write-Output "FAIL $i $($j.voice)"
  }
  if ($i % 10 -eq 0) { Write-Output "$i/$($jobs.Count)" }
}
$synth.Dispose()
Write-Output 'done'
