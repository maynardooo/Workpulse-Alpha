<?xml version="1.0" encoding="UTF-8"?>
<!--
  Transform XSL untuk `wix heat`: menghapus Component yang berisi File
  WorkPulseService.exe ATAU WorkPulseAgent.exe dari output heat.

  Alasan: kedua exe itu KeyPath di komponen hand-authored — Service di
  Service.wxs, Agent di komponen Agent hand-authored — dan satu file
  tidak boleh terdaftar di dua komponen (duplikat KeyPath).

  Cara pakai (dijalankan agen/CI di Windows, untuk KEDUA heat run):
    wix heat dir <publish-service> -out ServiceFiles.wxs -t heat-exclude-exe.xsl
    wix heat dir <publish-agent>   -out AgentFiles.wxs   -t heat-exclude-exe.xsl
  dengan direktori heat yang sesuai (ServiceFiles memakai INSTALLFOLDER,
  AgentFiles memakai AgentFolder — lihat README.md).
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

  <!-- ... kecuali Component yang berisi File exe Service atau Agent:
       hapus komponen itu seluruhnya dari output. -->
  <xsl:template match="wix:Component[wix:File[contains(@Source, 'WorkPulseService.exe') or contains(@Source, 'WorkPulseAgent.exe')]]" />
</xsl:stylesheet>
