<?xml version="1.0" encoding="UTF-8"?>
<!--
  Transform XSL untuk Heat: menghapus Component yang berisi File
  WorkPulseService.exe ATAU WorkPulseAgent.exe dari output heat — BESERTA
  ComponentRef yang menunjuk ke komponen itu. Serta menandai SEMUA
  Component hasil heat sebagai 64-bit (Win64="yes") — lihat template
  Win64 di bawah.

  Alasan: kedua exe itu KeyPath di komponen hand-authored — Service di
  Service.wxs, Agent di Agent.wxs — dan satu file tidak boleh terdaftar
  di dua komponen (duplikat KeyPath).

  ComponentRef WAJIB ikut dihapus: bila hanya Component yang dihapus
  sementara ComponentRef-nya tertinggal di ComponentGroup, linker gagal
  dengan WIX0094 (run 52121140655).

  Dipakai via item HarvestDirectory di WorkPulse.Installer.wixproj
  (metadata Transforms), untuk KEDUA harvest (ServiceFiles memakai
  INSTALLFOLDER, AgentFiles memakai AgentFolder). Di WiX v4/v5 TIDAK ADA
  subcommand `wix heat` — jangan kembalikan langkah heat CLI.
-->
<xsl:stylesheet version="1.0"
    xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
    xmlns:wix="http://wixtoolset.org/schemas/v4/wxs"
    xmlns:msxsl="urn:schemas-microsoft-com:xslt"
    exclude-result-prefixes="msxsl">
  <xsl:output method="xml" indent="yes" />
  <xsl:strip-space elements="*" />

  <!-- Identity transform: salin semuanya apa adanya ... -->
  <xsl:template match="@*|node()">
    <xsl:copy>
      <xsl:apply-templates select="@*|node()" />
    </xsl:copy>
  </xsl:template>

  <!-- Tandai SEMUA Component hasil heat sebagai 64-bit: INSTALLFOLDER dan
       AgentFolder ada di bawah ProgramFiles64Folder (64-bit), dan komponen
       tanpa Win64 default 32-bit → ICE80/WIX0204 (run 52127071214, 846
       baris: 420 komponen hasil heat + 3 hand-authored). Template ini
       kalah spesifik dari kedua template pengecualian di bawah (match
       dengan predikat), jadi komponen exe/appsettings tetap terhapus,
       bukan malah ditandai Win64. -->
  <xsl:template match="wix:Component">
    <xsl:copy>
      <xsl:attribute name="Win64">yes</xsl:attribute>
      <xsl:apply-templates select="@*|node()" />
    </xsl:copy>
  </xsl:template>

  <!-- ... kecuali Component yang berisi File exe Service atau Agent:
       hapus komponen itu seluruhnya dari output. -->
  <xsl:template match="wix:Component[wix:File[contains(@Source, 'WorkPulseService.exe') or contains(@Source, 'WorkPulseAgent.exe') or contains(@Source, 'appsettings.json')]]" />

  <!-- ... dan ComponentRef yang menunjuk ke komponen exe yang dihapus:
       hapus juga, kalau tidak linker gagal WIX0094. -->
  <xsl:template match="wix:ComponentRef[@Id = //wix:Component[wix:File[contains(@Source, 'WorkPulseService.exe') or contains(@Source, 'WorkPulseAgent.exe') or contains(@Source, 'appsettings.json')]]/@Id]" />
</xsl:stylesheet>
