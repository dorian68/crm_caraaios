import { z } from "zod";
import type { EmailListEntry, EmailListPreview } from "./prospect-email-list-contract";
import { normalizedIdentity } from "./prospect-email-source";

export const MAX_EMAIL_LIST_BYTES = 600_000;
export const MAX_EMAIL_LIST_ROWS = 10_000;
export class EmailListParseError extends Error {}
const aliases = {
  email:["email","mail","emailaddress","adresseemail","adressemail","emailprofessionnel","emailpro","workemail","businessemail","contactemail","primaryemail"],
  name:["name","fullname","nomcomplet","contactname","nomprenom","prenomnom","contact","champion"],
  firstName:["firstname","prenom","givenname","contactfirstname"],
  lastName:["lastname","nom","surname","familyname","contactlastname"],
  company:["company","companyname","entreprise","societe","organisation","organization","account","nomentreprise","nomsociete"],
  domain:["domain","companydomain","website","siteweb","site","domaine","domaineentreprise"]
} as const;
type Field = keyof typeof aliases;
function field(header:string):Field|null {
  const key = normalizedIdentity(header);
  return (Object.keys(aliases) as Field[]).find((name) => (aliases[name] as readonly string[]).includes(key)) ?? null;
}
export function emailListDomain(value:string) {
  try {const hostname=new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./,"");return hostname.includes(".") ? hostname : "";}
  catch {return "";}
}
/** Handles quoted separators/newlines and escaped quotes from CSV or Excel. */
function cells(content:string,delimiter:string) {
  const rows:string[][]=[];let row:string[]=[];let cell="";let quoted=false;
  for (let i=0;i<content.length;i++) {
    const char=content[i];
    if (char==='"') {
      if (quoted && content[i+1]==='"') {cell+='"';i++;}
      else if (quoted || !cell.trim()) quoted=!quoted;
      else cell+=char;
    } else if (!quoted && char===delimiter) {row.push(cell.trim());cell="";}
    else if (!quoted && char==='\n') {row.push(cell.trim());if(row.some(Boolean)) rows.push(row);row=[];cell="";}
    else cell+=char;
  }
  if (quoted) throw new EmailListParseError("Une cellule entre guillemets n’est pas refermée. Vérifiez le fichier CSV.");
  row.push(cell.trim());if(row.some(Boolean)) rows.push(row);
  if (rows.length>MAX_EMAIL_LIST_ROWS+1) throw new EmailListParseError(`La liste est limitée à ${MAX_EMAIL_LIST_ROWS.toLocaleString("fr-FR")} lignes par import.`);
  return rows;
}
function tableRows(content:string):{values:Record<string,string>;row:number}[] {
  const lines=content.split("\n").filter((line)=>line.trim());
  const separator=lines[0]?.match(/^sep=([;,\t|])$/i)?.[1];
  if (separator) lines.shift();
  const first=lines[0] ?? "";
  const delimiters=["\t",";",",","|"];
  let detected="";let score=-1;
  if(!separator) for(const candidate of delimiters) for(const line of lines.slice(0,20)) {
    try {
      const row=cells(line,candidate)[0] ?? [];
      if(row.some((cell)=>field(cell)==="email")) {
        const weight=row.filter((cell)=>field(cell)).length*100+row.length;
        if(weight>score) {detected=candidate;score=weight;}
      }
    } catch { /* Multiline quoted values are parsed with the full content below. */ }
  }
  const delimiter=separator || detected || delimiters.sort((a,b)=>(cells(first,b)[0]?.length ?? 0)-(cells(first,a)[0]?.length ?? 0))[0];
  const parsed=cells(lines.join("\n"),delimiter).map((row)=>delimiter==='|' ? row.filter((cell,index)=>!(cell==='' && (index===0 || index===row.length-1))) : row);
  const headerIndex=parsed.findIndex((row)=>row.some((cell)=>field(cell)==="email"));
  if (headerIndex<0) {
    return parsed.map((row,index)=>({values:{email:row.length===1 ? row[0] : ""},row:index+1}));
  }
  const headers=parsed[headerIndex];
  return parsed.slice(headerIndex+1).filter((row)=>!row.every((cell)=>/^:?-{2,}:?$/.test(cell.trim()))).map((row,index)=>({values:Object.fromEntries(headers.map((header,position)=>[header,row[position] ?? ""])),row:headerIndex+index+2}));
}
export function parseEmailList(input:string): {entries:EmailListEntry[];preview:EmailListPreview} {
  if (new TextEncoder().encode(input).length>MAX_EMAIL_LIST_BYTES) throw new EmailListParseError("Le fichier est trop volumineux. Limite : 600 Ko par import.");
  const content=input.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n").trim();
  if (!content) throw new EmailListParseError("Ajoutez un fichier ou collez votre liste d’emails.");
  let records:{values:Record<string,unknown>;row:number}[];
  if (/^[\[{]/.test(content)) {
    let data:unknown;
    try {data=JSON.parse(content);} catch {throw new EmailListParseError("Le contenu JSON est invalide.");}
    if (!Array.isArray(data)) throw new EmailListParseError("Le JSON doit contenir un tableau de contacts.");
    if (data.length>MAX_EMAIL_LIST_ROWS) throw new EmailListParseError("La liste dépasse 10 000 lignes.");
    records=data.map((value,index)=>({values:value && typeof value==="object" && !Array.isArray(value) ? value as Record<string,unknown> : {email:typeof value==="string" ? value : ""},row:index+1}));
  } else records=tableRows(content);
  const entries:EmailListEntry[]=[];const seen=new Set<string>();const issues:EmailListPreview["issues"]=[];
  let rejected=0;let duplicates=0;
  for (const record of records) {
    const mapped:Partial<Record<Field,string>>={};
    let ambiguous=false;
    for (const [header,value] of Object.entries(record.values)) {
      const target=field(header);
      if(target && typeof value==="string" && value.trim()) {
        if(mapped[target] && mapped[target]!==value.trim()) ambiguous=true;
        mapped[target]=value.trim();
      }
    }
    const email=(mapped.email ?? "").replace(/^mailto:/i,"").trim().toLowerCase();
    const name=(mapped.name || [mapped.firstName,mapped.lastName].filter(Boolean).join(" ")).replace(/\s+/g," ");
    const company=(mapped.company ?? "").replace(/\s+/g," ");
    if (ambiguous || !z.string().email().max(320).safeParse(email).success || /[\r\n]/.test(email) || name.length>200 || company.length>300) {
      rejected++;if(issues.length<6) issues.push({row:record.row,reason:ambiguous ? "Plusieurs colonnes donnent des valeurs différentes pour le même champ." : "Email absent ou invalide, ou nom trop long."});continue;
    }
    const domain=emailListDomain(mapped.domain ?? "") || email.split("@")[1];
    const key=JSON.stringify([normalizedIdentity(name),normalizedIdentity(company),email,domain]);
    if (seen.has(key)) {duplicates++;continue;}
    seen.add(key);entries.push({name,company,email,domain,row:record.row});
  }
  if (!entries.length) throw new EmailListParseError("Aucune adresse valide trouvée. Utilisez les colonnes Prénom, Nom, Entreprise, Email, ou une adresse par ligne.");
  return {entries,preview:{accepted:entries.length,rejected,duplicates,issues,sample:entries.slice(0,5)}};
}
