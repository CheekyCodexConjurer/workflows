#Requires -Version 5.1
# TOML - scanner/remover sintatico (subconjunto suportado):
#   comentarios (#), basic strings com escapes, literal strings, multi-line basic
#   ("""...""") e literal ('''...'''), arrays multi-linha, headers [tabela] e
#   [[array-de-tabelas]] reconhecidos apenas fora de strings, chaves pontuadas com
#   segmentos citados (["a.b"], [a."b"]); BOM UTF-8 inicial e ignorado para deteccao
#   de inicio de linha, mas preservado byte a byte na escrita.
# Get-TomlScan expoe Headers e LineIsCode (inicio de cada linha em estado 'code'),
# usado pelo install.ps1 para so reconhecer marcadores de comentario fora de strings.
# Politica fail-closed: qualquer constructo fora deste subconjunto (string,
# comentario ou delimitador '['/'{' sem fechamento, ']'/'}' orfao, cabecalho,
# escape ou segmento invalido) lanca erro; o
# chamador preserva o arquivo e reporta. Nada e removido por aproximacao.
# Funcoes autocontidas: sem dependencia de helpers do install.ps1.

# Valida um escape de string basica TOML e devolve quantos caracteres ele ocupa.
# Conjunto aceito (unico ponto de verdade, usado pelo leitor e pelo scanner):
#   b t n f r \" \\ uXXXX UXXXXXXXX.
# Com -AllowLineContinuation, '\' seguido de fim de linha e valido (string multilinha).
function Get-TomlEscapeConsumed {
    param([string]$Text, [int]$Index, [bool]$AllowLineContinuation = $false)
    $n = $Text.Length
    if (($Index + 1) -ge $n) { throw "TOML: escape incompleto" }
    $e = $Text[$Index + 1]
    if ($e -eq "`r" -or $e -eq "`n") {
        if (-not $AllowLineContinuation) { throw "TOML: continuacao de linha invalida em string basica" }
        if ($e -eq "`r" -and ($Index + 2) -lt $n -and $Text[$Index + 2] -eq "`n") { return 3 }
        return 2
    }
    if ($e -ceq '"' -or $e -ceq '\' -or $e -ceq 'b' -or $e -ceq 't' -or $e -ceq 'n' -or $e -ceq 'f' -or $e -ceq 'r') { return 2 }
    if ($e -ceq 'u' -or $e -ceq 'U') {
        $width = 4
        if ($e -ceq 'U') { $width = 8 }
        if (($Index + 2 + $width) -gt $n) { throw "TOML: escape unicode incompleto" }
        $hex = $Text.Substring($Index + 2, $width)
        if ($hex -notmatch '^[0-9A-Fa-f]+$') { throw "TOML: escape unicode invalido" }
        if ([Convert]::ToUInt32($hex, 16) -gt 0x10FFFF) { throw "TOML: code point invalido" }
        return (2 + $width)
    }
    throw "TOML: escape invalido"
}

function Read-TomlBasicString {
    param([string]$Text, [int]$Index)
    $n = $Text.Length
    $i = $Index + 1
    $sb = New-Object System.Text.StringBuilder
    while ($i -lt $n) {
        $c = $Text[$i]
        if ($c -eq '"') {
            return [pscustomobject]@{ Value = $sb.ToString(); End = $i + 1 }
        }
        if ($c -eq '\') {
            $consumed = Get-TomlEscapeConsumed -Text $Text -Index $i
            $e = $Text[$i + 1]
            if ($e -ceq '"') { [void]$sb.Append('"') }
            elseif ($e -ceq '\') { [void]$sb.Append('\') }
            elseif ($e -ceq 'b') { [void]$sb.Append([char]8) }
            elseif ($e -ceq 't') { [void]$sb.Append([char]9) }
            elseif ($e -ceq 'n') { [void]$sb.Append([char]10) }
            elseif ($e -ceq 'f') { [void]$sb.Append([char]12) }
            elseif ($e -ceq 'r') { [void]$sb.Append([char]13) }
            elseif ($e -ceq 'u' -or $e -ceq 'U') {
                $width = 4
                if ($e -ceq 'U') { $width = 8 }
                $hex = $Text.Substring($i + 2, $width)
                $code = [int][Convert]::ToUInt32($hex, 16)
                [void]$sb.Append([char]::ConvertFromUtf32($code))
            }
            $i += $consumed
            continue
        }
        if ($c -eq "`r" -or $c -eq "`n") { throw "TOML: string com quebra de linha" }
        [void]$sb.Append($c)
        $i++
    }
    throw "TOML: string basica sem fechamento"
}

function Read-TomlLiteralString {
    param([string]$Text, [int]$Index)
    $n = $Text.Length
    $i = $Index + 1
    $sb = New-Object System.Text.StringBuilder
    while ($i -lt $n) {
        $c = $Text[$i]
        if ($c -eq "'") {
            return [pscustomobject]@{ Value = $sb.ToString(); End = $i + 1 }
        }
        if ($c -eq "`r" -or $c -eq "`n") { throw "TOML: string literal com quebra de linha" }
        [void]$sb.Append($c)
        $i++
    }
    throw "TOML: string literal sem fechamento"
}

function Read-TomlHeader {
    param([string]$Text, [int]$Index)
    $n = $Text.Length
    $i = $Index
    $isArray = $false
    if (($i + 1) -lt $n -and $Text[$i + 1] -eq '[') {
        $isArray = $true
        $i += 2
    } else {
        $i++
    }
    $segments = [System.Collections.Generic.List[string]]::new()
    $expectSegment = $true
    while ($true) {
        while ($i -lt $n -and ($Text[$i] -eq ' ' -or $Text[$i] -eq "`t")) { $i++ }
        if ($i -ge $n) { throw "TOML: cabecalho sem fechamento" }
        $c = $Text[$i]
        if ($c -eq ']') {
            if ($expectSegment) { throw "TOML: cabecalho com segmento vazio" }
            if ($isArray) {
                if (($i + 1) -ge $n -or $Text[$i + 1] -ne ']') { throw "TOML: cabecalho de array sem fechamento '']]''" }
                $i += 2
            } else {
                $i++
            }
            break
        }
        if ($c -eq '"') {
            $q = Read-TomlBasicString -Text $Text -Index $i
            $segments.Add($q.Value)
            $i = $q.End
        } elseif ($c -eq "'") {
            $q = Read-TomlLiteralString -Text $Text -Index $i
            $segments.Add($q.Value)
            $i = $q.End
        } else {
            $j = $i
            while ($j -lt $n -and $Text[$j] -match '[A-Za-z0-9_-]') { $j++ }
            if ($j -eq $i) { throw "TOML: segmento de chave invalido" }
            $segments.Add($Text.Substring($i, $j - $i))
            $i = $j
        }
        $expectSegment = $false
        while ($i -lt $n -and ($Text[$i] -eq ' ' -or $Text[$i] -eq "`t")) { $i++ }
        if ($i -lt $n -and $Text[$i] -eq '.') { $i++; $expectSegment = $true; continue }
        if ($i -lt $n -and $Text[$i] -eq ']') { continue }
        throw "TOML: cabecalho invalido"
    }
    while ($i -lt $n -and ($Text[$i] -eq ' ' -or $Text[$i] -eq "`t")) { $i++ }
    if ($i -lt $n -and $Text[$i] -eq '#') {
        while ($i -lt $n -and $Text[$i] -ne "`r" -and $Text[$i] -ne "`n") { $i++ }
    }
    if ($i -lt $n -and $Text[$i] -ne "`r" -and $Text[$i] -ne "`n") {
        throw "TOML: conteudo apos cabecalho de tabela"
    }
    return [pscustomobject]@{ Segments = @($segments); IsArray = $isArray; Start = $Index; AfterIndex = $i }
}

function Get-TomlScan {
    param([string]$Text)
    $headers = [System.Collections.Generic.List[object]]::new()
    $lineStates = [System.Collections.Generic.List[bool]]::new()
    $lineStates.Add($true)
    $n = $Text.Length
    $i = 0
    $lineStart = 0
    $atLineStart = $true
    $state = 'code'
    $depth = 0
    while ($i -lt $n) {
        $c = $Text[$i]
        if ($state -eq 'code') {
            if ($c -eq "`r" -or $c -eq "`n") {
                if ($c -eq "`r" -and ($i + 1) -lt $n -and $Text[$i + 1] -eq "`n") { $i++ }
                $i++
                $lineStart = $i
                $atLineStart = $true
                $lineStates.Add($true)
                continue
            }
            if ($atLineStart -and [int]$c -eq 0xFEFF) {
                $i++
                if ($lineStart -lt $i) { $lineStart = $i }
                continue
            }
            if ($atLineStart -and ($c -eq ' ' -or $c -eq "`t")) { $i++; continue }
            if ($c -eq '#') {
                while ($i -lt $n -and $Text[$i] -ne "`r" -and $Text[$i] -ne "`n") { $i++ }
                continue
            }
            if ($atLineStart -and $depth -eq 0 -and $c -eq '[') {
                $header = Read-TomlHeader -Text $Text -Index $i
                $header | Add-Member -NotePropertyName LineStart -NotePropertyValue $lineStart
                $headers.Add($header)
                $i = $header.AfterIndex
                $atLineStart = $false
                continue
            }
            if ($c -eq '"') {
                if (($i + 2) -lt $n -and $Text[$i + 1] -eq '"' -and $Text[$i + 2] -eq '"') {
                    $state = 'mlbasic'
                    $i += 3
                    $atLineStart = $false
                    continue
                }
                $state = 'basic'
                $i++
                $atLineStart = $false
                continue
            }
            if ($c -eq "'") {
                if (($i + 2) -lt $n -and $Text[$i + 1] -eq "'" -and $Text[$i + 2] -eq "'") {
                    $state = 'mlliteral'
                    $i += 3
                    $atLineStart = $false
                    continue
                }
                $state = 'literal'
                $i++
                $atLineStart = $false
                continue
            }
            if ($c -eq '[' -or $c -eq '{') { $depth++ }
            elseif ($c -eq ']' -or $c -eq '}') {
                if ($depth -le 0) { throw "TOML: ']' ou '}' sem abertura correspondente" }
                $depth--
            }
            $i++
            $atLineStart = $false
            continue
        }
        if ($state -eq 'basic') {
            if ($c -eq '\') {
                $i += (Get-TomlEscapeConsumed -Text $Text -Index $i)
                continue
            }
            if ($c -eq '"') { $state = 'code'; $i++; continue }
            if ($c -eq "`r" -or $c -eq "`n") { throw "TOML: string basica sem fechamento" }
            $i++
            continue
        }
        if ($state -eq 'literal') {
            if ($c -eq "'") { $state = 'code'; $i++; continue }
            if ($c -eq "`r" -or $c -eq "`n") { throw "TOML: string literal sem fechamento" }
            $i++
            continue
        }
        if ($state -eq 'mlbasic') {
            if ($c -eq '\') {
                # 'Line ending backslash' (TOML 1.0): espacos/tabs entre o '\' e a
                # quebra de linha fazem parte da continuacao e sao validos; sem
                # isso, TOML valido era rejeitado e o arquivo preservado a toa.
                $tail = $i + 1
                while ($tail -lt $n -and ($Text[$tail] -eq ' ' -or $Text[$tail] -eq "`t")) { $tail++ }
                if ($tail -lt $n -and ($Text[$tail] -eq "`r" -or $Text[$tail] -eq "`n")) {
                    $i = $tail + 1
                    if ($Text[$tail] -eq "`r" -and $i -lt $n -and $Text[$i] -eq "`n") { $i++ }
                    $lineStates.Add($false)
                    while ($i -lt $n -and ($Text[$i] -eq ' ' -or $Text[$i] -eq "`t" -or $Text[$i] -eq "`r" -or $Text[$i] -eq "`n")) {
                        if ($Text[$i] -eq "`r") {
                            if (($i + 1) -lt $n -and $Text[$i + 1] -eq "`n") { $i++ }
                            $lineStates.Add($false)
                        } elseif ($Text[$i] -eq "`n") {
                            $lineStates.Add($false)
                        }
                        $i++
                    }
                    continue
                }
                $i += (Get-TomlEscapeConsumed -Text $Text -Index $i)
                continue
            }
            if ($c -eq '"') {
                $run = 0
                while (($i + $run) -lt $n -and $Text[$i + $run] -eq '"') { $run++ }
                if ($run -ge 3) {
                    if (($run - 3) -gt 2) { throw "TOML: sequencia de aspas invalida" }
                    $i += $run
                    $state = 'code'
                    continue
                }
                $i += $run
                continue
            }
            if ($c -eq "`r" -or $c -eq "`n") {
                if ($c -eq "`r" -and ($i + 1) -lt $n -and $Text[$i + 1] -eq "`n") { $i++ }
                $i++
                $lineStates.Add($false)
                continue
            }
            $i++
            continue
        }
        if ($state -eq 'mlliteral') {
            if ($c -eq "'") {
                $run = 0
                while (($i + $run) -lt $n -and $Text[$i + $run] -eq "'") { $run++ }
                if ($run -ge 3) {
                    if (($run - 3) -gt 2) { throw "TOML: sequencia de aspas invalida" }
                    $i += $run
                    $state = 'code'
                    continue
                }
                $i += $run
                continue
            }
            if ($c -eq "`r" -or $c -eq "`n") {
                if ($c -eq "`r" -and ($i + 1) -lt $n -and $Text[$i + 1] -eq "`n") { $i++ }
                $i++
                $lineStates.Add($false)
                continue
            }
            $i++
            continue
        }
    }
    if ($state -ne 'code') { throw "TOML: string multilinha sem fechamento" }
    if ($depth -ne 0) { throw "TOML: '[' ou '{' sem fechamento no fim do arquivo" }
    return [pscustomobject]@{ Headers = @($headers); LineIsCode = @($lineStates) }
}

function Get-TomlHeaders {
    param([string]$Text)
    return @((Get-TomlScan -Text $Text).Headers)
}

function Test-TomlNameMatch {
    param($Segments, $Target)
    if ($Segments.Count -lt $Target.Count) { return $false }
    for ($k = 0; $k -lt $Target.Count; $k++) {
        if ($Segments[$k] -cne $Target[$k]) { return $false }
    }
    return $true
}

function Remove-TomlSections {
    param([string]$Text, [string[]]$Names)
    $headers = @(Get-TomlHeaders -Text $Text)
    $targets = [System.Collections.Generic.List[object]]::new()
    foreach ($name in $Names) { $targets.Add(@($name.Split('.'))) }
    $flags = [System.Collections.Generic.List[bool]]::new()
    foreach ($header in $headers) {
        $matched = $false
        foreach ($target in $targets) {
            if (Test-TomlNameMatch -Segments $header.Segments -Target $target) { $matched = $true; break }
        }
        $flags.Add($matched)
    }
    if (-not ($flags -contains $true)) { return $Text }
    $result = $Text
    for ($k = $headers.Count - 1; $k -ge 0; $k--) {
        if (-not $flags[$k]) { continue }
        $start = $headers[$k].LineStart
        if (($k + 1) -lt $headers.Count) { $end = $headers[$k + 1].LineStart } else { $end = $result.Length }
        $result = $result.Substring(0, $start) + $result.Substring($end)
    }
    $remaining = @(Get-TomlHeaders -Text $result)
    foreach ($header in $remaining) {
        foreach ($target in $targets) {
            if (Test-TomlNameMatch -Segments $header.Segments -Target $target) {
                throw "TOML: secao alvo persiste apos a edicao"
            }
        }
    }
    return $result
}
