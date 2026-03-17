$source = Get-ChildItem -Path . -Exclude 'node_modules','.git','smart-parking-system.zip','zip-it.ps1' | ForEach-Object { $_.FullName }
if ($source) {
    Compress-Archive -Path $source -DestinationPath './smart-parking-system.zip' -Force
    $size = [math]::Round((Get-Item './smart-parking-system.zip').Length / 1MB, 2)
    Write-Host "Created smart-parking-system.zip ($size MB)"
} else {
    Write-Host "No files found"
}
