#Requires -Version 5.1
# JSONC - leitor tolerante e remocao minima por spans (subconjunto suportado):
#   comentarios // e /* */, trailing commas, strings com escapes (\uXXXX incluso),
#   objetos e arrays aninhados, literais true/false/null e numeros JSON.
# Politica fail-closed: qualquer constructo fora deste subconjunto (string ou
# comentario sem fechamento, literal nao suportado, chave "mcp" duplicada, valor
# de "mcp" ou de "mcp.servers" nao-objeto) lanca erro; o chamador preserva o
# arquivo e reporta.
# Membros legados sao removidos nas duas camadas suportadas ("mcp.<nome>" e
# "mcp.servers.<nome>"), por spans, preservando comentarios e todo o restante
# byte a byte; nenhuma quebra de linha e removida (pode sobrar linha vazia ou
# virgula final, ambos validos em JSONC) e o conjunto de chaves de cada camada e
# reconferido apos cada remocao e ao final, com falha fechada em divergencia.
# RemainingKeys agrega as chaves das duas camadas.
# Funcoes autocontidas: sem dependencia de helpers do install.ps1.

function Get-JsoncWs {
    param([string]$Text, [int]$Index)
    $n = $Text.Length
    $i = $Index
    while ($i -lt $n) {
        $c = $Text[$i]
        if ($c -eq ' ' -or $c -eq "`t" -or $c -eq "`r" -or $c -eq "`n" -or [int]$c -eq 0xFEFF) { $i++; continue }
        if ($c -eq '/' -and ($i + 1) -lt $n) {
            if ($Text[$i + 1] -eq '/') {
                $i += 2
                while ($i -lt $n -and $Text[$i] -ne "`n" -and $Text[$i] -ne "`r") { $i++ }
                continue
            }
            if ($Text[$i + 1] -eq '*') {
                $end = $Text.IndexOf('*/', $i + 2)
                if ($end -lt 0) { throw "comentario de bloco sem fechamento" }
                $i = $end + 2
                continue
            }
        }
        break
    }
    return $i
}

function Read-JsonString {
    param([string]$Text, [int]$Index)
    $n = $Text.Length
    $i = $Index + 1
    $sb = New-Object System.Text.StringBuilder
    while ($i -lt $n) {
        $c = $Text[$i]
        if ($c -eq '\') {
            if (($i + 1) -ge $n) { throw "escape JSON incompleto" }
            $e = $Text[$i + 1]
            $consumed = 2
            if ($e -ceq '"') { [void]$sb.Append('"') }
            elseif ($e -ceq '\') { [void]$sb.Append('\') }
            elseif ($e -ceq '/') { [void]$sb.Append('/') }
            elseif ($e -ceq 'b') { [void]$sb.Append([char]8) }
            elseif ($e -ceq 'f') { [void]$sb.Append([char]12) }
            elseif ($e -ceq 'n') { [void]$sb.Append([char]10) }
            elseif ($e -ceq 'r') { [void]$sb.Append([char]13) }
            elseif ($e -ceq 't') { [void]$sb.Append([char]9) }
            elseif ($e -ceq 'u') {
                if (($i + 5) -ge $n) { throw "escape unicode incompleto" }
                $hex = $Text.Substring($i + 2, 4)
                if ($hex -notmatch '^[0-9A-Fa-f]{4}$') { throw "escape unicode invalido" }
                [void]$sb.Append([char][int]("0x$hex"))
                $consumed = 6
            } else { throw "escape JSON invalido" }
            $i += $consumed
            continue
        }
        if ($c -eq '"') {
            return [pscustomobject]@{ Value = $sb.ToString(); Start = $Index; End = $i + 1 }
        }
        if ($c -eq "`r" -or $c -eq "`n") { throw "string JSON com quebra de linha" }
        [void]$sb.Append($c)
        $i++
    }
    throw "string JSON sem fechamento"
}

function Get-JsonValueEnd {
    param([string]$Text, [int]$Index)
    $i = Get-JsoncWs -Text $Text -Index $Index
    if ($i -ge $Text.Length) { throw "valor JSON ausente" }
    $c = $Text[$i]
    if ($c -eq '{') { return Get-JsonCompositeEnd -Text $Text -Index $i -OpenChar '{' -CloseChar '}' }
    if ($c -eq '[') { return Get-JsonCompositeEnd -Text $Text -Index $i -OpenChar '[' -CloseChar ']' }
    if ($c -eq '"') { return (Read-JsonString -Text $Text -Index $i).End }
    $j = $i
    while ($j -lt $Text.Length) {
        $d = $Text[$j]
        if ($d -eq ',' -or $d -eq '}' -or $d -eq ']' -or $d -eq ' ' -or $d -eq "`t" -or $d -eq "`r" -or $d -eq "`n" -or $d -eq '/') { break }
        $j++
    }
    if ($j -eq $i) { throw "valor JSON invalido" }
    $token = $Text.Substring($i, $j - $i)
    if ($token -notmatch '^(true|false|null|-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?)$') {
        throw "literal JSON nao suportado: $token"
    }
    return $j
}

function Get-JsonCompositeEnd {
    param([string]$Text, [int]$Index, [string]$OpenChar, [string]$CloseChar)
    $n = $Text.Length
    $i = $Index + 1
    while ($true) {
        $i = Get-JsoncWs -Text $Text -Index $i
        if ($i -ge $n) { throw "objeto/array JSON sem fechamento" }
        if ($Text[$i] -eq $CloseChar) { return $i + 1 }
        if ($OpenChar -eq '{') {
            if ($Text[$i] -ne '"') { throw "chave JSON deve ser string" }
            $key = Read-JsonString -Text $Text -Index $i
            $i = Get-JsoncWs -Text $Text -Index $key.End
            if ($i -ge $n -or $Text[$i] -ne ':') { throw "':' ausente apos chave JSON" }
            $i++
            $i = Get-JsonValueEnd -Text $Text -Index $i
        } else {
            $i = Get-JsonValueEnd -Text $Text -Index $i
        }
        $i = Get-JsoncWs -Text $Text -Index $i
        if ($i -lt $n -and $Text[$i] -eq ',') { $i++; continue }
        if ($i -lt $n -and $Text[$i] -eq $CloseChar) { return $i + 1 }
        throw "separador JSON invalido"
    }
}

function Test-JsoncSyntax {
    param([string]$Text)
    $start = Get-JsoncWs -Text $Text -Index 0
    if ($start -ge $Text.Length) { throw "JSON vazio" }
    $end = Get-JsonValueEnd -Text $Text -Index $start
    $tail = Get-JsoncWs -Text $Text -Index $end
    if ($tail -ne $Text.Length) { throw "conteudo extra apos o JSON" }
}

function Get-JsoncObjectMembers {
    param([string]$Text, [int]$ObjectStart)
    if ($Text[$ObjectStart] -ne '{') { throw "JSON: nao e um objeto" }
    $members = [System.Collections.Generic.List[object]]::new()
    $i = $ObjectStart + 1
    $previousComma = -1
    while ($true) {
        $i = Get-JsoncWs -Text $Text -Index $i
        if ($i -ge $Text.Length) { throw "objeto JSON sem fechamento" }
        if ($Text[$i] -eq '}') { break }
        $key = Read-JsonString -Text $Text -Index $i
        $i = Get-JsoncWs -Text $Text -Index $key.End
        if ($i -ge $Text.Length -or $Text[$i] -ne ':') { throw "':' ausente apos chave JSON" }
        $i++
        $valueStart = Get-JsoncWs -Text $Text -Index $i
        $valueEnd = Get-JsonValueEnd -Text $Text -Index $valueStart
        $i = Get-JsoncWs -Text $Text -Index $valueEnd
        $commaAfter = -1
        if ($i -lt $Text.Length -and $Text[$i] -eq ',') {
            $commaAfter = $i
            $i++
        }
        $members.Add([pscustomobject]@{
            Key          = $key.Value
            KeyStart     = $key.Start
            ValueStart   = $valueStart
            ValueEnd     = $valueEnd
            CommaBefore  = $previousComma
            CommaAfter   = $commaAfter
        })
        $previousComma = $commaAfter
    }
    return @($members)
}

function Get-JsoncLineIndentStart {
    param([string]$Text, [int]$KeyStart)
    $start = $KeyStart
    while ($start -gt 0 -and ($Text[$start - 1] -eq ' ' -or $Text[$start - 1] -eq "`t")) { $start-- }
    return $start
}

function Test-JsoncKeySequenceEqual {
    param($Expected, $Actual)
    $expectedList = @($Expected)
    $actualList = @($Actual)
    if ($expectedList.Count -ne $actualList.Count) { return $false }
    for ($i = 0; $i -lt $expectedList.Count; $i++) {
        if ($expectedList[$i] -cne $actualList[$i]) { return $false }
    }
    return $true
}

function Get-JsoncObjectKeys {
    param([string]$Text, [int]$ObjectStart)
    return @(@(Get-JsoncObjectMembers -Text $Text -ObjectStart $ObjectStart) | ForEach-Object { $_.Key })
}

function Get-JsoncMemberByKey {
    param([string]$Text, [int]$ObjectStart, [string]$Key)
    $members = @(Get-JsoncObjectMembers -Text $Text -ObjectStart $ObjectStart)
    $found = @($members | Where-Object { $_.Key -ceq $Key })
    if ($found.Count -eq 0) { return $null }
    if ($found.Count -gt 1) { throw "chave '$Key' duplicada no objeto JSONC" }
    return $found[0]
}

# Remove, por spans, os membros de $Keys do objeto em $ObjectStart (indice
# estavel: toda edicao ocorre depois dele) e reconfere o conjunto de chaves
# apos cada remocao. Acrescenta os nomes removidos em $Removed.
function Remove-JsoncMemberKeysAt {
    param([string]$Text, [int]$ObjectStart, [string[]]$Keys, $Removed)
    $result = $Text
    while ($true) {
        $members = @(Get-JsoncObjectMembers -Text $result -ObjectStart $ObjectStart)
        $beforeKeys = @($members | ForEach-Object { $_.Key })
        $victim = $null
        foreach ($member in $members) {
            if ($Keys -ccontains $member.Key) { $victim = $member; break }
        }
        if ($null -eq $victim) { break }
        if ($victim.CommaAfter -ge 0) {
            $start = Get-JsoncLineIndentStart -Text $result -KeyStart $victim.KeyStart
            $result = $result.Substring(0, $start) + $result.Substring($victim.CommaAfter + 1)
        } elseif ($victim.CommaBefore -ge 0) {
            $between = $result.Substring($victim.CommaBefore + 1, $victim.KeyStart - $victim.CommaBefore - 1)
            if ($between.IndexOf("`n") -ge 0 -or $between.IndexOf("`r") -ge 0 -or $between.IndexOf('/') -ge 0) {
                $start = Get-JsoncLineIndentStart -Text $result -KeyStart $victim.KeyStart
                $result = $result.Substring(0, $start) + $result.Substring($victim.ValueEnd)
            } else {
                $result = $result.Substring(0, $victim.CommaBefore) + $result.Substring($victim.ValueEnd)
            }
        } else {
            $start = Get-JsoncLineIndentStart -Text $result -KeyStart $victim.KeyStart
            $result = $result.Substring(0, $start) + $result.Substring($victim.ValueEnd)
        }
        $Removed.Add($victim.Key)
        $afterKeys = @(Get-JsoncObjectKeys -Text $result -ObjectStart $ObjectStart)
        $expectedNow = [System.Collections.Generic.List[string]]::new()
        $skippedVictim = $false
        foreach ($key in $beforeKeys) {
            if (-not $skippedVictim -and $key -ceq $victim.Key) { $skippedVictim = $true; continue }
            $expectedNow.Add($key)
        }
        if (-not (Test-JsoncKeySequenceEqual -Expected @($expectedNow) -Actual $afterKeys)) {
            throw "JSONC: conjunto de chaves divergiu apos a remocao (falha fechada)"
        }
    }
    return $result
}

function Remove-JsoncMcpEntries {
    param([string]$Text, [string[]]$Keys)
    Test-JsoncSyntax -Text $Text
    $rootStart = Get-JsoncWs -Text $Text -Index 0
    if ($Text[$rootStart] -ne '{') { throw "raiz da config nao e um objeto JSON" }
    $top = @(Get-JsoncObjectMembers -Text $Text -ObjectStart $rootStart)
    $mcpMembers = @($top | Where-Object { $_.Key -ceq 'mcp' })
    if ($mcpMembers.Count -eq 0) { return [pscustomobject]@{ Text = $Text; Removed = @(); RemainingKeys = @() } }
    if ($mcpMembers.Count -gt 1) { throw "chave 'mcp' duplicada no topo da config" }
    $mcpStart = $mcpMembers[0].ValueStart
    if ($Text[$mcpStart] -ne '{') { throw "valor de 'mcp' nao e um objeto" }
    $initialKeys = @(Get-JsoncObjectKeys -Text $Text -ObjectStart $mcpStart)
    $serversMember = Get-JsoncMemberByKey -Text $Text -ObjectStart $mcpStart -Key 'servers'
    $expectServers = $null -ne $serversMember
    $initialServerKeys = @()
    if ($expectServers) {
        if ($Text[$serversMember.ValueStart] -ne '{') { throw "valor de 'mcp.servers' nao e um objeto" }
        $initialServerKeys = @(Get-JsoncObjectKeys -Text $Text -ObjectStart $serversMember.ValueStart)
    }
    $expectedKeys = @($initialKeys | Where-Object { $Keys -cnotcontains $_ })
    $expectedServerKeys = @($initialServerKeys | Where-Object { $Keys -cnotcontains $_ })
    $removed = [System.Collections.Generic.List[string]]::new()
    $result = $Text
    # Camada 1: mcp.<nome> (o inicio do objeto 'mcp' permanece estavel).
    $result = Remove-JsoncMemberKeysAt -Text $result -ObjectStart $mcpStart -Keys $Keys -Removed $removed
    # Camada 2: mcp.servers.<nome> (recalculada sobre o texto ja editado).
    if ($expectServers) {
        $serversNow = Get-JsoncMemberByKey -Text $result -ObjectStart $mcpStart -Key 'servers'
        if ($null -eq $serversNow) {
            if ($Keys -ccontains 'servers') { $expectServers = $false }
            else { throw "JSONC: 'mcp.servers' desapareceu durante a edicao (falha fechada)" }
        } else {
            if ($result[$serversNow.ValueStart] -ne '{') { throw "valor de 'mcp.servers' nao e um objeto" }
            $result = Remove-JsoncMemberKeysAt -Text $result -ObjectStart $serversNow.ValueStart -Keys $Keys -Removed $removed
        }
    }
    Test-JsoncSyntax -Text $result
    # Revalidacao final das duas camadas (fail-closed em divergencia).
    $finalRootStart = Get-JsoncWs -Text $result -Index 0
    $finalMcp = Get-JsoncMemberByKey -Text $result -ObjectStart $finalRootStart -Key 'mcp'
    if ($null -eq $finalMcp) { throw "JSONC: chave 'mcp' ausente apos a edicao (falha fechada)" }
    $finalMcpStart = $finalMcp.ValueStart
    $finalKeys = @(Get-JsoncObjectKeys -Text $result -ObjectStart $finalMcpStart)
    $finalServerKeys = @()
    $finalServers = Get-JsoncMemberByKey -Text $result -ObjectStart $finalMcpStart -Key 'servers'
    if ($null -ne $finalServers) {
        if ($result[$finalServers.ValueStart] -ne '{') { throw "valor de 'mcp.servers' nao e um objeto" }
        $finalServerKeys = @(Get-JsoncObjectKeys -Text $result -ObjectStart $finalServers.ValueStart)
    }
    if (-not (Test-JsoncKeySequenceEqual -Expected $expectedKeys -Actual $finalKeys)) {
        throw "JSONC: conjunto final de chaves divergiu (falha fechada)"
    }
    if ($expectServers) {
        if ($null -eq $finalServers) { throw "JSONC: 'mcp.servers' ausente apos a edicao (falha fechada)" }
        if (-not (Test-JsoncKeySequenceEqual -Expected $expectedServerKeys -Actual $finalServerKeys)) {
            throw "JSONC: conjunto final de chaves de 'mcp.servers' divergiu (falha fechada)"
        }
    }
    foreach ($memberKey in @($finalKeys + $finalServerKeys)) {
        if ($Keys -ccontains $memberKey) { throw "chave legada persiste apos a edicao" }
    }
    return [pscustomobject]@{
        Text          = $result
        Removed       = @($removed)
        RemainingKeys = @($finalKeys + $finalServerKeys)
    }
}
