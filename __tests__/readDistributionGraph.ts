import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** 从公开入口沿本地引用检查整个产物。外部包保留导入语句，不读取其实现。 */
export async function readDistributionGraph(entry: string): Promise<string> {
  const files = new Set([fileURLToPath(new URL('../' + entry, import.meta.url))]);
  const sources: string[] = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    sources.push(source);
    // 包括再导出、无绑定的副作用导入、动态 import 和 CommonJS require。
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (fileName.startsWith('.')) files.add(resolve(dirname(file), fileName));
    }
  }
  return sources.join('\n');
}
