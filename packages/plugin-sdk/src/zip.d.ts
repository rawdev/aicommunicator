export interface ZipMember { name: string; blob: Blob }
export function zipInputs(entries: ZipMember[], maxBytes: number): Promise<Blob>;
export function zipInputs(entries: ZipMember[], maxBytes: number, report: (done: number, total: number) => boolean): Promise<Blob | null>;
