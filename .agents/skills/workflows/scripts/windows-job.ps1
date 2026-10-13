#Requires -Version 5.1
# A suspended process is assigned to a Windows Job before its first instruction.
# Kill-on-close also covers descendants when the original parent exits early.
param([Parameter(Mandatory=$true)][string]$Request)
$ErrorActionPreference = 'Stop'
$jobRequest = Get-Content -LiteralPath $Request -Raw -Encoding UTF8 | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static class WfJob {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long a,b; public uint flags; public UIntPtr min,max; public uint count;
    public UIntPtr affinity; public uint priority,scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct IO {
    public ulong a,b,c,d,e,f;
  }
  [StructLayout(LayoutKind.Sequential)] struct Extended {
    public Basic basic; public IO io; public UIntPtr a,b,c,d;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
    public uint cb; public string reserved,desktop,title; public uint x,y,w,h,xc,yc,fill,flags;
    public ushort show,reserved2; public IntPtr reservedPtr,input,output,error;
  }
  [StructLayout(LayoutKind.Sequential)] struct Info {
    public IntPtr process,thread; public uint pid,tid;
  }
  [StructLayout(LayoutKind.Sequential)] struct Security {
    public uint length; public IntPtr descriptor;
    [MarshalAs(UnmanagedType.Bool)] public bool inherit;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a,string b);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref Extended info,uint len);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr a,IntPtr b,bool inherit,uint flags,IntPtr env,string cwd,ref Startup startup,out Info info);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateFile(string name,uint access,uint share,ref Security security,uint disposition,uint flags,IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr handle,out uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr handle,uint code);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr handle,uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static void Check(bool ok) { if(!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static string Quote(string s) {
    var b=new StringBuilder("\""); int n=0;
    foreach(char c in s) {
      if(c=='\\') { n++; continue; }
      if(c=='\"') { b.Append('\\',n*2+1); b.Append(c); n=0; continue; }
      b.Append('\\',n); n=0; b.Append(c);
    }
    b.Append('\\',n*2); return b.Append('"').ToString();
  }
  public static string Run(string exe,string[] argv,string cwd,string stdout,string stderr,uint timeout) {
    IntPtr job=IntPtr.Zero,output=IntPtr.Zero,error=IntPtr.Zero,input=IntPtr.Zero;
    Info proc=new Info(); bool launched=false;
    try {
      job=CreateJobObject(IntPtr.Zero,null); Check(job!=IntPtr.Zero);
      var limits=new Extended(); limits.basic.flags=0x2000;
      Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(limits)));
      var security=new Security(); security.length=(uint)Marshal.SizeOf(security); security.inherit=true;
      output=CreateFile(stdout,0x40000000,3,ref security,2,0x80,IntPtr.Zero);
      error=CreateFile(stderr,0x40000000,3,ref security,2,0x80,IntPtr.Zero);
      input=CreateFile("NUL",0x80000000,3,ref security,3,0x80,IntPtr.Zero);
      Check(output.ToInt64()!=-1 && error.ToInt64()!=-1 && input.ToInt64()!=-1);
      var si=new Startup(); si.cb=(uint)Marshal.SizeOf(si); si.flags=0x100;
      si.output=output; si.error=error; si.input=input;
      var command=new StringBuilder(Quote(exe)); foreach(string arg in argv) command.Append(" ").Append(Quote(arg));
      Check(CreateProcess(exe,command,IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,cwd,ref si,out proc));
      launched=true;
      Check(AssignProcessToJobObject(job,proc.process));
      Check(ResumeThread(proc.thread)!=0xffffffff);
      bool expired=WaitForSingleObject(proc.process,timeout)==258;
      if(expired) { Check(TerminateJobObject(job,124)); WaitForSingleObject(proc.process,5000); }
      uint code; Check(GetExitCodeProcess(proc.process,out code));
      // Remaining descendants cannot escape after a successful parent exit.
      Check(TerminateJobObject(job,expired?124u:0u));
      return "{\"exitCode\":"+(expired?124u:code)+",\"timedOut\":"+(expired?"true":"false")+",\"pid\":"+proc.pid+"}";
    } finally {
      if(launched && proc.process!=IntPtr.Zero) { TerminateProcess(proc.process,124); CloseHandle(proc.process); }
      if(proc.thread!=IntPtr.Zero) CloseHandle(proc.thread);
      if(job!=IntPtr.Zero) CloseHandle(job);
      foreach(var h in new[]{output,error,input}) if(h!=IntPtr.Zero && h.ToInt64()!=-1) CloseHandle(h);
    }
  }
}
'@
$jobExe = (Get-Command $jobRequest.argv[0] -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($jobExe -match '\.(cmd|bat)$') { throw 'Use o executavel real, nao um wrapper cmd/bat.' }
$jobArgs = [string[]]@($jobRequest.argv | Select-Object -Skip 1)
[WfJob]::Run($jobExe, $jobArgs, $jobRequest.cwd, $jobRequest.stdout, $jobRequest.stderr, [uint32]$jobRequest.timeoutMs)
