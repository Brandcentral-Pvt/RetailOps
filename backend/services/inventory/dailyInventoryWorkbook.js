'use strict';

const {inflateRawSync} = require('node:zlib');

const XLS_SIGNATURE = Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
const MAX_COLUMNS = 128;
const MAX_EXPANDED_BYTES = 64*1024*1024;

function workbookFormat(bytes) {
  if (bytes.length>=8 && bytes.subarray(0,8).equals(XLS_SIGNATURE)) return 'xls';
  if (bytes.length>=4 && bytes.readUInt32LE(0)===0x04034b50) return 'xlsx';
  return null;
}

// SheetJS processes ZIP entries in memory. Check the actual expanded byte lengths before allowing a workbook through.
function validateZip(bytes) {
  let end=bytes.length-22;
  const first=Math.max(0,bytes.length-65557);
  for(;end>=first;end--) {
    if(bytes.readUInt32LE(end)===0x06054b50 && end+22+bytes.readUInt16LE(end+20)===bytes.length) break;
  }
  if(end<first) throw Error('Incomplete Excel archive.');
  const entries=bytes.readUInt16LE(end+10);
  let index=bytes.readUInt32LE(end+16), expanded=0;
  if(bytes.readUInt32LE(end+4)!==0 || bytes.readUInt16LE(end+8)!==entries ||
    !entries || entries>2048 || index+bytes.readUInt32LE(end+12)!==end) throw Error('Unsupported Excel archive.');
  for(let i=0;i<entries;i++) {
    if(index+46>end || bytes.readUInt32LE(index)!==0x02014b50) throw Error('Invalid Excel archive directory.');
    const flags=bytes.readUInt16LE(index+8),method=bytes.readUInt16LE(index+10);
    const compressed=bytes.readUInt32LE(index+20),size=bytes.readUInt32LE(index+24),local=bytes.readUInt32LE(index+42);
    const nameSize=bytes.readUInt16LE(index+28),extraSize=bytes.readUInt16LE(index+30),commentSize=bytes.readUInt16LE(index+32);
    if((flags&1) || ![0,8].includes(method) || local+30>index || bytes.readUInt32LE(local)!==0x04034b50 ||
      bytes.readUInt16LE(local+8)!==method || bytes.readUInt16LE(local+6)!==flags) throw Error('Unsupported or encrypted Excel entry.');
    expanded+=size;
    if(expanded>MAX_EXPANDED_BYTES) throw Error('Expanded Excel workbook exceeds 64 MiB.');
    const start=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
    if(start+compressed>index || index+46+nameSize+extraSize+commentSize>end) throw Error('Incomplete Excel entry.');
    if (!(flags&8) && (bytes.readUInt32LE(local+18)!==compressed || bytes.readUInt32LE(local+22)!==size)) throw Error('Inconsistent Excel entry sizes.');
    const data=bytes.subarray(start,start+compressed);
    const actual=method===0?data.length:inflateRawSync(data,{maxOutputLength:Math.max(1,size)}).length;
    if(actual!==size) throw Error('Invalid Excel entry size.');
    index+=46+nameSize+extraSize+commentSize;
  }
  if(index!==end) throw Error('Invalid Excel archive directory length.');
}

function cellText(cell,quantity,XLSX) {
  if(!cell || cell.t==='z') return '';
  if(cell.t==='e') throw Error('An Excel cell contains an error. Correct the workbook before uploading.');
  if(cell.f && cell.v==null) {
    const literal=/^"((?:[^"]|"")*)"$/.exec(cell.f);
    if(literal) return literal[1].replaceAll('""','"');
    throw Error('A formula has no saved result. Recalculate and save the workbook before uploading.');
  }
  if(quantity && cell.t==='n') return String(cell.v);
  return XLSX.utils.format_cell(cell);
}

// Return text for the existing CSV validator. File extensions and browser MIME types do not decide how files are parsed.
function workbookCsv(bytes, format, label, maxRows, maxBytes) {
  const XLSX=require('xlsx');
  try {
    if(format==='xlsx') validateZip(bytes);
    const book=XLSX.read(bytes,{type:'buffer',sheets:0,cellText:true,cellFormula:true});
    const sheet=book.Sheets[book.SheetNames[0]];
    if(!sheet?.['!ref']) throw Error('The first worksheet is empty.');
    const range=XLSX.utils.decode_range(sheet['!ref']);
    if(range.e.r>=maxRows+1 || range.e.c>=MAX_COLUMNS) throw Error('The first sheet exceeds '+maxRows+' data rows or '+MAX_COLUMNS+' columns.');
    // A stale worksheet dimension can omit trailing populated cells even though the reader parsed them.
    for(const address of Object.keys(sheet)) {
      if(address.startsWith('!')) continue;
      const pos=XLSX.utils.decode_cell(address);
      if(pos.r<range.s.r || pos.r>range.e.r || pos.c<range.s.c || pos.c>range.e.c) throw Error('Worksheet dimensions omit a populated cell. Resave the workbook.');
    }
    const lines=[], quantityColumns=new Set();
    let size=0;
    for(let row=range.s.r;row<=range.e.r;row++) {
      const values=[];
      for(let col=range.s.c;col<=range.e.c;col++) {
        const cell=sheet[XLSX.utils.encode_cell({r:row,c:col})];
        const value=cellText(cell,quantityColumns.has(col),XLSX);
        if(row===range.s.r && ['old_quantity','new_quantity','available units'].includes(value.trim().toLowerCase())) quantityColumns.add(col);
        values.push(/[",\r\n]/.test(value)?'"'+value.replaceAll('"','""')+'"':value);
      }
      // Preserve empty record numbers without sending all-empty columns to the CSV row validator.
      const line=values.some(Boolean)?values.join(','):'';
      size+=Buffer.byteLength(line)+1;
      if(size>maxBytes) throw Error('First worksheet exceeds '+Math.floor(maxBytes/1024/1024)+' MiB of inventory data.');
      lines.push(line);
    }
    return lines.join('\n');
  } catch(err) {
    const error=new Error(label+' workbook could not be read. '+(err.message||'Check the file and first worksheet.'));
    error.status=400;error.statusCode=400;error.code='INVALID_INVENTORY_WORKBOOK';
    throw error;
  }
}
module.exports={workbookFormat,workbookCsv};
