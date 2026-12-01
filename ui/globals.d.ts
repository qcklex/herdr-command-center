declare const THREE: any;
interface Window {
  ccFiles?: { pathOf(file: File): string; save(name: string, bytes: ArrayBuffer): Promise<{ ok: boolean; message?: string }> };
  ccPill?: { size?: (w: number, h: number) => void; act?: (a: string) => void; onVoice?: (fn: (e: any) => void) => void; [k: string]: any };
}
