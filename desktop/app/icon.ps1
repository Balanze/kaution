# Draws icon.ico from the shapes of the dashboard's web/logo.svg, on a white tile so its black part shows on a dark taskbar.
# Only needed when the logo changes: powershell -File app\icon.ps1
Add-Type -AssemblyName System.Drawing
$sizes = 16, 20, 24, 32, 40, 48, 64, 256
$shapes = @(@('#D3202C', @(0,0, 104,0, 86,360, 18,360)), @('#D3202C', @(8,392, 96,392, 96,480, 8,480)), @('#17181a', @(128,178, 322,0, 322,124, 195.6,240, 322,356, 322,480, 128,302)))
$images = foreach ($n in $sizes) {
  $b = New-Object Drawing.Bitmap $n, $n; $g = [Drawing.Graphics]::FromImage($b); $g.SmoothingMode = 'AntiAlias'; $g.PixelOffsetMode = 'HighQuality'
  $r = $n * 0.36; $e = $n - $r; $tile = New-Object Drawing.Drawing2D.GraphicsPath
  $tile.AddArc(0, 0, $r, $r, 180, 90); $tile.AddArc($e, 0, $r, $r, 270, 90); $tile.AddArc($e, $e, $r, $r, 0, 90); $tile.AddArc(0, $e, $r, $r, 90, 90); $tile.CloseFigure()
  $g.FillPath([Drawing.Brushes]::White, $tile)
  $k = $n * 0.68 / 480; $x = ($n - 322 * $k) / 2; $y = ($n - 480 * $k) / 2
  foreach ($s in $shapes) {
    $p = for ($i = 0; $i -lt $s[1].Count; $i += 2) { New-Object Drawing.PointF ($x + $s[1][$i] * $k), ($y + $s[1][$i + 1] * $k) }
    $g.FillPolygon((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml($s[0]))), [Drawing.PointF[]]$p)
  }
  $m = New-Object IO.MemoryStream; $b.Save($m, [Drawing.Imaging.ImageFormat]::Png); , $m.ToArray()
}
$o = New-Object IO.MemoryStream; $w = New-Object IO.BinaryWriter $o
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count); $at = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $d = [byte]($sizes[$i] % 256); $w.Write($d); $w.Write($d); $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$images[$i].Length); $w.Write([uint32]$at); $at += $images[$i].Length
}
foreach ($i in $images) { $w.Write([byte[]]$i) }
[IO.File]::WriteAllBytes((Join-Path $PSScriptRoot 'icon.ico'), $o.ToArray())
