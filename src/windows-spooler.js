'use strict';

const { execFile } = require('child_process');
const crypto = require('crypto');

async function defaultPrinterName(run = execFile) {
  const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
@(Get-CimInstance Win32_Printer | Where-Object { $_.Default } | Select-Object -ExpandProperty Name) | ConvertTo-Json -Compress`;
  return new Promise((resolve, reject) => run('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 5000, maxBuffer: 128 * 1024, encoding: 'utf8' },
    (error, stdout) => {
      if (error) return reject(new Error('Could not read the Windows default printer'));
      try {
        const text = stdout.replace(/^\uFEFF/, '').trim();
        const value = text ? JSON.parse(text) : [];
        const names = Array.isArray(value) ? value : [value];
        resolve(names.length === 1 && typeof names[0] === 'string' ? names[0] : null);
      } catch (_) { reject(new Error('Invalid Windows default printer response')); }
    }));
}

// Manual setup only. Never wait on a driver or enumerate forms during a sale.
async function describeQueue(printerName, run = execFile) {
  if (typeof printerName !== 'string' || !printerName.trim() || printerName.length > 256) throw Error('Select a printer.');
  const name = Buffer.from(printerName,'utf8').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${name}'))
$p = Get-Printer | Where-Object { $_.Name -eq $name } | Select-Object -First 1
if (!$p) { throw 'Queue unavailable' }
$info = [ordered]@{ driver=$p.DriverName; port=$p.PortName; status=[string]$p.PrinterStatus; jobs=$p.JobCount; forms=@() }
try {
  Add-Type -AssemblyName System.Drawing
  $settings = New-Object System.Drawing.Printing.PrinterSettings
  $settings.PrinterName = $name
  if ($settings.IsValid) {
    $page = $settings.DefaultPageSettings
    $info.supportsColour = $settings.SupportsColor
    $info.form = $page.PaperSize.PaperName
    $info.paperWidthMm = [Math]::Round($page.PaperSize.Width * 0.254,1)
    $info.paperHeightMm = [Math]::Round($page.PaperSize.Height * 0.254,1)
    $info.orientation = if ($page.Landscape) { 'landscape' } else { 'portrait' }
    $info.printableMm = [Math]::Round($page.PrintableArea.Width * 0.254,1)
    $info.forms = @($settings.PaperSizes | ForEach-Object { $_.PaperName } | Select-Object -First 128)
  }
} catch { }
$info | ConvertTo-Json -Compress
`;
  return new Promise((resolve,reject)=>run('powershell.exe',
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:10000,maxBuffer:128*1024,encoding:'utf8'}, (error,out)=>{
      try {
        if (error) throw error;
        const data=JSON.parse(out.replace(/^\uFEFF/,'').trim());
        if (!data.driver) throw Error('Missing driver');
        if (/[\/@]/.test(data.port)) data.port='Network port';
        resolve(data);
      } catch (_) { reject(Error('Windows could not read printer details. Check the queue in Windows Settings.')); }
    }));
}

function result(printerName, values = {}) {
  return { printerName, jobId: null, state: 'failed', submitted: false,
    error: '', retryable: true, success: false, ...values };
}

function inspectWindows(printerName, run = execFile) {
  // Pass names as data, never interpolate them into PowerShell expressions.
  const name = Buffer.from(JSON.stringify(String(printerName)), 'utf8').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$name = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${name}')) | ConvertFrom-Json
$p = @(Get-CimInstance Win32_Printer | Where-Object { $_.Name -ceq $name })
if ($p.Count -ne 1) { @{present=$false;jobs=@()} | ConvertTo-Json -Compress; exit }
$p = $p[0]
$portPresent = $true
$devicePresent = $true
if ($p.PortName -match '^USB[0-9]+$') {
  # PrintManagement is not available on every supported Windows installation.
  # A failed optional port probe is not evidence that the printer is unplugged.
  try { $portPresent = @((Get-PrinterPort -ErrorAction Stop) | Where-Object { $_.Name -ceq $p.PortName }).Count -gt 0 } catch { $portPresent = $true }
  if ($p.PNPDeviceID) {
    try { $devicePresent = @((Get-CimInstance Win32_PnPEntity -ErrorAction Stop) | Where-Object { $_.PNPDeviceID -eq $p.PNPDeviceID -and $_.ConfigManagerErrorCode -eq 0 }).Count -gt 0 } catch { $devicePresent = $true }
  }
}
try {
  $jobs = @(Get-PrintJob -PrinterName $name -ErrorAction Stop | ForEach-Object {
    @{id=[int]$_.ID;document=[string]$_.DocumentName;status=[string]$_.JobStatus}
  })
} catch {
  # Win32_PrintJob works without the PrintManagement PowerShell module.
  # Name is '<printer>, <job id>'; split at the last comma (names can contain commas).
  $jobs = @(Get-CimInstance Win32_PrintJob -ErrorAction Stop | Where-Object {
    $separator = $_.Name.LastIndexOf(',')
    $separator -ge 0 -and $_.Name.Substring(0, $separator) -ceq $name
  } | ForEach-Object {
    @{id=[int]$_.JobId;document=[string]$_.Document;status=([string]$_.JobStatus + ' ' + [string]$_.Status)}
  })
}
@{present=$true;detectedError=[int]$p.DetectedErrorState;workOffline=[bool]$p.WorkOffline;offline=($p.PrinterStatus -eq 7 -or $p.ExtendedPrinterStatus -eq 7);portPresent=$portPresent;devicePresent=$devicePresent;jobs=$jobs} | ConvertTo-Json -Depth 4 -Compress
`;
  return new Promise((resolve, reject) => run('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' },
    (error, stdout, stderr) => {
      if (error) {
        const reason = error.killed ? 'Windows queue inspection timed out' :
          error.code === 'ENOENT' ? 'Windows PowerShell was not found' :
          String(stderr || error.message || 'Windows queue service unavailable').trim().split(/\r?\n/)[0].slice(0, 240);
        return reject(new Error('Could not inspect the Windows printer queue: ' + reason));
      }
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim())); }
      catch (_) { reject(new Error('Invalid Windows printer queue response')); }
    }));
}

// Small USB jobs can leave the queue before even one post-submit CIM
// query finishes. Start observing first. Only trust the exact document
// title and a positive job ID, never an aggregate page counter.
function watchDocument(printerName, documentName) {
  const input = Buffer.from(JSON.stringify([printerName, documentName])).toString('base64');
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Printing
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${input}')) | ConvertFrom-Json
$server = New-Object System.Printing.LocalPrintServer
$queue = $server.GetPrintQueue($data[0])
$watch = [Diagnostics.Stopwatch]::StartNew()
[Console]::WriteLine('READY')
while ($watch.ElapsedMilliseconds -lt 5000) {
  foreach ($job in $queue.GetPrintJobInfoCollection()) {
    if ($job.Name -ceq $data[1] -and $job.JobIdentifier -gt 0) {
      [Console]::WriteLine(([string]$job.JobIdentifier + ':' + [string]$job.JobStatus))
      exit
    }
  }
  Start-Sleep -Milliseconds 20
}`;
  const child = require('child_process').spawn('powershell.exe',
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    { windowsHide:true, stdio:['ignore','pipe','ignore'], timeout:8000 });
  let ready, finish, buffer = '';
  const started = new Promise(resolve => { ready = resolve; });
  const observed = new Promise(resolve => { finish = resolve; });
  const stop = () => { ready(); finish(null); };
  child.once('error', stop);
  child.once('close', stop);
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (line.trim() === 'READY') ready();
      const match = line.trim().match(/^(\d+):(.*)$/);
      if (match) finish({ id:Number(match[1]), document:documentName, status:match[2] });
    }
  });
  return { started, observed, close: () => { if (child.exitCode === null) child.kill(); } };
}

function createSpooler({ inspect = inspectWindows, platform = process.platform, watch = watchDocument,
  timeoutMs = 5000, now = Date.now, delay = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const active = new Map();
  function existing(snapshot, printerName, documentName) {
    const job = (snapshot.jobs || []).find(j => j.document === documentName && Number(j.id) > 0);
    if (!job) return null;
    const blocked = /error|offline|blocked|intervention/i.test(job.status || '');
    return result(printerName, { jobId: Number(job.id), state: blocked ? 'blocked' : 'spooled',
      submitted: true, success: !blocked, retryable: false,
      error: blocked ? 'An existing spooler job needs attention; do not submit another copy' : '' });
  }
  async function find(printerName, documentName) {
    if (platform !== 'win32') return null;
    return existing(await inspect(printerName), printerName, documentName);
  }
  async function perform({ printerName, documentName, submit, observe = false }) {
    if (!printerName) return result('', { error: 'Select an exact printer name' });
    if (platform !== 'win32') return submit(documentName);
    let started = false, watcher;
    try {
      const snapshot = await inspect(printerName);
      const found = existing(snapshot, printerName, documentName);
      if (found) return found;
      if (!snapshot.present) return result(printerName, { error: 'Printer not found: ' + printerName });
      if (snapshot.workOffline || snapshot.offline || snapshot.portPresent === false || snapshot.devicePresent === false) {
        return result(printerName, { state: 'offline', error: 'Printer offline/disconnected' });
      }
      // Win32_Printer.DetectedErrorState. A low roll is still usable.
      const fault = {
        4:'No paper. Load the roll and close the cover.',
        6:'Out of toner. Check the cartridge.',
        7:'Printer cover open. Close it firmly and check the paper.',
        8:'Paper jam. Clear the jam before printing.',
        9:'Printer offline. Check the connection.',
        10:'Printer needs service.',
        11:'Printer output bin full.'
      }[snapshot.detectedError];
      if (fault) return result(printerName,{state:'blocked',retryable:false,error:fault+' No new job sent. Check earlier jobs before retrying.'});
      if (observe) {
        try {
          watcher = watch(printerName, documentName);
          await watcher.started;
        } catch (_) { watcher = null; } // Keep the standard snapshot path.
      }
      started = true;
      const submission = await submit(documentName);
      // StartDocPrinter's positive return is direct evidence of a spooler job.
      if (Number(submission?.jobId) > 0) return result(printerName, { ...submission,
        jobId: Number(submission.jobId), submitted: true, retryable: false,
        state: submission.success ? 'spooled' : 'blocked' });
      if (watcher && submission?.success) {
        const job = await Promise.race([watcher.observed, delay(300).then(() => null)]);
        const match = job && existing({ jobs:[job] }, printerName, documentName);
        if (match) return match;
      }
      const deadline = now() + timeoutMs;
      do {
        const observed = existing(await inspect(printerName), printerName, documentName);
        if (observed) return submission?.success ? observed : result(printerName, {
          ...observed, success: false, state: 'blocked',
          error: submission?.error || submission?.reason || 'Submission failed after creating a spooler job',
        });
        await delay(100);
      } while (now() < deadline);
      // Absence from a snapshot is not proof that a fast job never existed.
      // Fail closed: leave pending for reconciliation, never send another copy.
      return result(printerName, { state: 'unknown', submitted: !!submission?.success,
        error: submission?.error || submission?.reason || 'Windows could not confirm completion. Check the paper and print queue before printing again.', retryable: false });
    } catch (error) {
      return result(printerName, { state: started ? 'unknown' : 'failed', error: error.message,
        retryable: !started });
    } finally {
      watcher?.close();
    }
  }
  function submit(options) {
    const key = JSON.stringify([options.printerName, options.documentName]);
    if (active.has(key)) return active.get(key);
    const pending = perform(options).finally(() => active.delete(key));
    active.set(key, pending);
    return pending;
  }
  return { submit, find };
}

const service = createSpooler();
module.exports = { ...service, createSpooler, result, defaultPrinterName, inspectWindows, describeQueue,
  documentName: (key, index) => 'Posnic-KOT-' + crypto.createHash('sha256').update(`${key}:${index}`).digest('hex').slice(0, 32) };
