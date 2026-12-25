$last = $null
while ($true) {
  $c = Get-Clipboard -Raw -ErrorAction SilentlyContinue
  if ($null -eq $c) { $c = "" }
  if ($c -ne $last) {
    if ($c.Length -gt 0 -and $c.Length -lt 2000) {
      $b = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($c))
      [Console]::Out.WriteLine($b)
      [Console]::Out.Flush()
    }
    $last = $c
  }
  Start-Sleep -Milliseconds 700
}
