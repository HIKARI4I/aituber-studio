using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Windows.Forms;
class Setup {
 static Assembly assembly=Assembly.GetExecutingAssembly();
 static string title="AITuber Studio";
 static void Install(byte[] package,string root) {
  byte[] signature=new byte[256], zip=new byte[package.Length-256];
  Buffer.BlockCopy(package,0,signature,0,256);
  Buffer.BlockCopy(package,256,zip,0,zip.Length);
  using(var reader=new StreamReader(assembly.GetManifestResourceStream("release.pub")))
  using(var rsa=new RSACryptoServiceProvider(new CspParameters(24))){
   rsa.PersistKeyInCsp=false;
   rsa.FromXmlString(reader.ReadToEnd());
   if(!rsa.VerifyData(zip,"SHA256",signature))throw new InvalidDataException("パッケージの署名が一致しません。");
  }
  root=Path.GetFullPath(root)+Path.DirectorySeparatorChar;
  Directory.CreateDirectory(root);
  using(var z=new ZipArchive(new MemoryStream(zip),ZipArchiveMode.Read)){
   const string prefix="aituber-studio/";
   foreach(var entry in z.Entries){
    if(!entry.FullName.StartsWith(prefix,StringComparison.Ordinal))throw new InvalidDataException();
    string rel=entry.FullName.Substring(prefix.Length);
    string dest=Path.GetFullPath(Path.Combine(root,rel));
    if(rel.Contains(":")||rel.Contains("..")||!dest.StartsWith(root,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException();
    if(entry.Name=="")continue;
    if(File.Exists(dest)&&(rel.StartsWith("character/")||rel.StartsWith("filters/")||rel.StartsWith("plugins/")))continue;
    Directory.CreateDirectory(Path.GetDirectoryName(dest));
    string temp=dest+"."+Guid.NewGuid().ToString("N");
    entry.ExtractToFile(temp);
    if(File.Exists(dest)) File.Replace(temp,dest,null); else File.Move(temp,dest);
   }
  }
 }
 static void Link(string name,string path,string args,string root){
  dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
  dynamic link=shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),name+".lnk"));
  link.TargetPath=path;link.Arguments=args;link.WorkingDirectory=root;link.Save();
 }
 [STAThread] static int Main(string[] args){
  bool test=args.Length==3&&args[0]=="--test";
  try{
   string root=test?args[1]:Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AITuberStudio");
   string file=test?args[2]:"";
   if(args.Length==1&&args[0]=="--update"){
    using(var dialog=new OpenFileDialog{Filter="Studio 更新|*.aitupdate"}){
     if(dialog.ShowDialog()!=DialogResult.OK)return 0;
     file=dialog.FileName;
    }
   }
   if(!test&&MessageBox.Show("アプリを終了してから続行してください。\n次の場所にインストール・更新します。\n"+root+"\n\n起動には Python 3.11〜3.13 と初回のネット接続が必要です。",title,MessageBoxButtons.OKCancel)!=DialogResult.OK)return 0;
   if(file!="")Install(File.ReadAllBytes(file),root);
   else using(var stream=assembly.GetManifestResourceStream("payload")){
    using(var buffer=new MemoryStream()){stream.CopyTo(buffer);Install(buffer.ToArray(),root);}
   }
   if(test)return 0;
   string exe=Path.Combine(root,"StudioSetup.exe");
   if(!String.Equals(exe,assembly.Location,StringComparison.OrdinalIgnoreCase))File.Copy(assembly.Location,exe,true);
   Link(title,Path.Combine(root,"start.bat"),"",root);
   Link(title+" 更新",exe,"--update",root);
   MessageBox.Show("完了しました。スタートメニューから AITuber Studio を開いてください。",title);
   return 0;
  }catch(Exception e){if(!test)MessageBox.Show(e.Message,title);return 1;}
 }
}
