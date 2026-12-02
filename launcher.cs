using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace LightAFEditorLauncher
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string serverJs = Path.Combine(baseDir, "server.js");

            if (!File.Exists(serverJs))
            {
                MessageBox.Show(
                    "Could not find server.js in:\n" + baseDir,
                    "LightAF Editor",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            string fileToOpen = (args != null && args.Length > 0 && File.Exists(args[0])) ? args[0] : null;
            bool alreadyRunning = IsPortOpen("127.0.0.1", 4173);

            if (!alreadyRunning)
            {
                string localNode = Path.Combine(baseDir, "bin", "node.exe");
                string nodeExe = File.Exists(localNode) ? localNode : "node";
                Process nodeProc = null;

                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = nodeExe,
                        Arguments = "\"server.js\" --auto-exit",
                        WorkingDirectory = baseDir,
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        WindowStyle = ProcessWindowStyle.Hidden
                    };
                    nodeProc = Process.Start(psi);
                }
                catch (Exception ex)
                {
                    LogLauncher(baseDir, "FATAL", "Failed to start Node.js (" + nodeExe + "): " + ex.Message);
                    MessageBox.Show(
                        "Failed to start Node.js (" + nodeExe + "):\n" + ex.Message,
                        "LightAF Editor",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }

                for (int i = 0; i < 40; i++)
                {
                    if (IsPortOpen("127.0.0.1", 4173)) break;
                    if (nodeProc != null && nodeProc.HasExited)
                    {
                        int exitCode = nodeProc.ExitCode;
                        LogLauncher(baseDir, "FATAL", "Backend server exited unexpectedly during startup (exit code " + exitCode + ").");
                        ShowStartupErrorWithLogs(
                            baseDir,
                            "LightAF Editor failed to start (exit code " + exitCode + ")."
                        );
                        return;
                    }
                    Thread.Sleep(125);
                }

                if (!IsPortOpen("127.0.0.1", 4173))
                {
                    LogLauncher(baseDir, "ERROR", "Timed out waiting for backend server on port 4173.");
                    ShowStartupErrorWithLogs(
                        baseDir,
                        "LightAF Editor took too long to start and did not respond on port 4173."
                    );
                    return;
                }
            }

            string importedId = null;
            if (!string.IsNullOrEmpty(fileToOpen))
            {
                importedId = ImportFile(baseDir, fileToOpen, alreadyRunning);
                // If already running, the open window polls /api/pending-imports and loads it
                if (alreadyRunning) return;
            }

            string url = "http://127.0.0.1:4173";
            if (!string.IsNullOrEmpty(importedId))
            {
                url += "/?import=" + Uri.EscapeDataString(importedId);
            }

            string edgePath = FindEdge();
            if (!string.IsNullOrEmpty(edgePath))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = edgePath,
                    Arguments = "--app=" + url + " --window-size=1360,840",
                    UseShellExecute = true
                });
            }
            else
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = url,
                    UseShellExecute = true
                });
            }
        }

        static bool IsPortOpen(string host, int port)
        {
            try
            {
                using (var client = new TcpClient())
                {
                    client.Connect(host, port);
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        static string ImportFile(string baseDir, string filePath, bool queueForOpenWindow)
        {
            try
            {
                string escapedPath = filePath.Replace("\\", "\\\\").Replace("\"", "\\\"");
                string json = "{\"filePath\":\"" + escapedPath + "\",\"queue\":" + (queueForOpenWindow ? "true" : "false") + "}";
                byte[] bytes = Encoding.UTF8.GetBytes(json);

                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:4173/api/import-path");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.ContentLength = bytes.Length;
                req.Timeout = 15000;

                using (var stream = req.GetRequestStream())
                {
                    stream.Write(bytes, 0, bytes.Length);
                }

                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    string body = reader.ReadToEnd();
                    var m = Regex.Match(body, "\"id\"\\s*:\\s*\"([^\"]+)\"");
                    return m.Success ? m.Groups[1].Value : null;
                }
            }
            catch (Exception ex)
            {
                LogLauncher(baseDir, "ERROR", "ImportFile failed: " + ex.Message);
                return null;
            }
        }

        static void LogLauncher(string baseDir, string level, string message)
        {
            try
            {
                string logsDir = Path.Combine(baseDir, "data", "logs");
                Directory.CreateDirectory(logsDir);
                string logPath = Path.Combine(logsDir, "launcher.log");
                string line = DateTime.UtcNow.ToString("o") + " [" + level + "] " + message + Environment.NewLine;
                File.AppendAllText(logPath, line, Encoding.UTF8);
            }
            catch
            {
                // Never fail launcher due to logging
            }
        }

        static void ShowStartupErrorWithLogs(string baseDir, string summary)
        {
            var res = MessageBox.Show(
                summary + "\n\nWould you like to open the logs folder to inspect or report this issue?",
                "LightAF Editor",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Error
            );
            if (res == DialogResult.Yes)
            {
                try
                {
                    string logsDir = Path.Combine(baseDir, "data", "logs");
                    Directory.CreateDirectory(logsDir);
                    Process.Start("explorer.exe", logsDir);
                }
                catch { }
            }
        }

        static string FindEdge()
        {
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "Edge", "Application", "msedge.exe")
            };
            foreach (string path in candidates)
            {
                if (!string.IsNullOrEmpty(path) && File.Exists(path))
                    return path;
            }
            return null;
        }
    }
}
