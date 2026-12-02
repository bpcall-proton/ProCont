import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { ActCell } from './actVerification'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

interface PositionedText {
  x: number
  y: number
  width: number
  text: string
}

function linesToRows(items: PositionedText[]) {
  const lines: PositionedText[][] = []
  for (const item of [...items].sort((left, right) => right.y - left.y)) {
    const line = lines.find((current) => Math.abs(current[0].y - item.y) < 3)
    if (line) line.push(item)
    else lines.push([item])
  }
  return lines.map((line) => {
    const cells: string[] = []
    let lastEnd = -Infinity
    for (const item of line.sort((left, right) => left.x - right.x)) {
      if (cells.length > 0 && item.x - lastEnd < 6) {
        cells[cells.length - 1] += ` ${item.text}`
      } else {
        cells.push(item.text)
      }
      lastEnd = item.x + item.width
    }
    return cells.map((cell) => cell.trim())
  })
}

export async function pdfRowsFromFile(file: File) {
  const document = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
  }).promise
  const rows: ActCell[][] = []
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    const page = await document.getPage(pageNumber)
    const content = await page.getTextContent()
    const items: PositionedText[] = []
    for (const item of content.items) {
      if (!('str' in item) || !item.str.trim()) continue
      items.push({
        x: item.transform[4],
        y: item.transform[5],
        width: item.width,
        text: item.str,
      })
    }
    rows.push(...linesToRows(items))
  }
  await document.destroy()
  return {
    rows,
    text: rows.map((row) => row.join(' ')).join('\n'),
  }
}
