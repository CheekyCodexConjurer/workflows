#Requires -Version 5.1
param([Parameter(Mandatory=$true,Position=0)][ValidateSet('ledger','gate','watch','guard','handoff','hook')][string]$Action,
      [Parameter(ValueFromRemainingArguments=$true)][string[]]$WfArgs)
$ErrorActionPreference = 'Stop'
$wfScript = Join-Path $PSScriptRoot ("wf-{0}.mjs" -f $Action)
& node $wfScript @WfArgs
exit $LASTEXITCODE
