export type EmailListEntry = { name:string; company:string; email:string; domain:string; row:number };
export type EmailListPreview = {
  accepted:number; duplicates:number; rejected:number;
  issues:{row:number;reason:string}[]; sample:EmailListEntry[];
};
export type EmailListStatus = { totalEntries:number; lists:{id:string;name:string;entries:number;importedAt:string}[] };
export type EmailListCandidate = {
  id:string; name:string; company:string; email:string; listName:string;
  match:"exact"|"name"|"company"|"email"|"search"; reason:string;
};
export type EmailListSearch = { candidates:EmailListCandidate[]; total:number; applied:boolean; message:string };
