# A job with programs in it is ended: when its count is 0, and when each program answers as gone, by the wait and by its exit code; and whether one still does anything after the count is 0
param([int]$Rounds, [string]$Node, [string]$Label)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:RUNNER_TEMP ('job-' + $PID); New-Item -ItemType Directory $dir | Out-Null
Add-Type -OutputType ConsoleApplication -OutputAssembly "$dir\spin.exe" -TypeDefinition @'
using System; using System.IO.MemoryMappedFiles;
public static class Spin { public static void Main(string[] a) { using (var m = MemoryMappedFile.OpenExisting(a[0])) using (var v = m.CreateViewAccessor()) { long n = 0; int at = int.Parse(a[1]) * 8; for (;;) v.Write(at, ++n); } } }
'@
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics; using System.IO.MemoryMappedFiles; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class M {
  [StructLayout(LayoutKind.Sequential)] public struct A { public long a, b, c, d; public uint f, Total, Active, Ended; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct SI { public int cb; public string r, d, t; public int x, y, xs, ys, xc, yc, fa, fl; public short sw, cb2; public IntPtr r2, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] public struct PI { public IntPtr p, t; public int pid, tid; }
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr a, string n);
  [DllImport("kernel32")] static extern bool QueryInformationJobObject(IntPtr j, int k, out A i, int s, IntPtr r);
  [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32")] static extern bool TerminateJobObject(IntPtr j, uint c);
  [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string a, StringBuilder l, IntPtr x, IntPtr y, bool h, uint f, IntPtr e, string d, ref SI s, out PI p);
  [DllImport("kernel32")] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out uint c);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr h);
  static double Ms(long t) { return t * 1000.0 / Stopwatch.Frequency; }
  static string Row(List<double> l) { l.Sort(); return string.Format("median {0:0.00} p99 {1:0.00} most {2:0.00} ms", l[l.Count / 2], l[(int)(l.Count * 0.99)], l[l.Count - 1]); }
  public static string Go(int rounds, string[] lines, bool counters, int warm) {
    var gap = new List<double>(); var code = new List<double>(); int later = 0, still = 0, moved = 0; int size = Marshal.SizeOf(typeof(A));
    using (var m = MemoryMappedFile.CreateNew("it-spin-" + Process.GetCurrentProcess().Id, 4096)) using (var v = m.CreateViewAccessor())
    for (int r = 0; r < rounds; r++) {
      IntPtr j = CreateJobObjectW(IntPtr.Zero, null); var ps = new List<PI>(); for (int i = 0; i < 4; i++) v.Write(i * 8, 0L);
      foreach (string l in lines) { var s = new SI(); s.cb = Marshal.SizeOf(typeof(SI)); PI p; if (!CreateProcessW(null, new StringBuilder(l), IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, null, ref s, out p)) throw new Exception("not started: " + l); AssignProcessToJobObject(j, p.p); ResumeThread(p.t); ps.Add(p); }
      if (counters) for (int i = 0; i < lines.Length; i++) while (v.ReadInt64(i * 8) == 0) Thread.Sleep(1); else Thread.Sleep(warm);
      A a; TerminateJobObject(j, 1); do QueryInformationJobObject(j, 1, out a, size, IntPtr.Zero); while (a.Active != 0);
      long zero = Stopwatch.GetTimestamp(); var n = new long[lines.Length]; for (int i = 0; i < n.Length; i++) n[i] = v.ReadInt64(i * 8);
      bool any = false; double most = 0, mostCode = 0;
      foreach (var p in ps) { uint c; if (WaitForSingleObject(p.p, 0) != 0) any = true; GetExitCodeProcess(p.p, out c); if (c == 259) { still++; while (c == 259) GetExitCodeProcess(p.p, out c); mostCode = Math.Max(mostCode, Ms(Stopwatch.GetTimestamp() - zero)); } }
      foreach (var p in ps) { WaitForSingleObject(p.p, 60000); most = Math.Max(most, Ms(Stopwatch.GetTimestamp() - zero)); }
      if (any) later++; gap.Add(any ? most : 0); code.Add(mostCode); Thread.Sleep(5); for (int i = 0; i < n.Length; i++) if (v.ReadInt64(i * 8) != n[i]) moved++;
      foreach (var p in ps) { CloseHandle(p.p); CloseHandle(p.t); } CloseHandle(j);
    }
    return string.Format("{0} rounds: count 0 before a program was signalled in {1}; until the last was: {2}; exit code still 'running' {3} times, {4}; a program did something after count 0: {5}", rounds, later, Row(gap), still, Row(code), counters ? moved.ToString() : "not looked at");
  }
}
'@
$map = 'it-spin-' + $PID
"COUNT $Label, two of Node: " + [M]::Go($Rounds, @("`"$Node`" -e setInterval(()=>{},1000)", "`"$Node`" -e setInterval(()=>{},1000)"), $false, 150)
"COUNT $Label, two that never stop counting: " + [M]::Go($Rounds, @("`"$dir\spin.exe`" $map 0", "`"$dir\spin.exe`" $map 1"), $true, 0)
