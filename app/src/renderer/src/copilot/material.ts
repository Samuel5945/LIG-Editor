/** 素材投喂：从文件抽取纯文本（txt/md/html 直读；pdf 用 pdfjs-dist） */

import * as pdfjs from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

export async function extractFileText(file: File): Promise<string> {
  const name = file.name.toLowerCase()
  let text: string
  if (name.endsWith('.pdf')) {
    text = await extractPdfText(await file.arrayBuffer())
  } else {
    // txt / md / html 等文本类直读全文
    text = await file.text()
  }
  // 附件全文交给主进程按当前模型窗口压缩；这里不再写死 20000 字，避免长文后半段永远不可见
  return text.trim()
}

async function extractPdfText(buf: ArrayBuffer): Promise<string> {
  const task = pdfjs.getDocument({ data: buf })
  const doc = await task.promise
  const pages: string[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    pages.push(
      content.items
        .map((it) => ('str' in it ? it.str : ''))
        .join(' ')
    )
  }
  await task.destroy()
  return pages.join('\n\n')
}
