// Pièces justificatives à joindre : devis, facture, bon de livraison, feuille de comptage.
import { api } from '../../lib/api';
import { useAct } from './shared';
export function FilePicker({ files, onChange }: { files: any[]; onChange: (f: any[]) => void }) {
  const { act, busy } = useAct(); const send = (f?: File) => f && act(() => { const fd = new FormData(); fd.append('file', f); return api.post('/store/attachments', fd); }, 'Pièce ajoutée').then((a) => a && onChange([...files, a]));
  return <div><span className="mb-1 block text-xs font-medium text-ink-700">Pièces justificatives (PDF, JPEG, PNG)</span><input type="file" aria-label="Ajouter une pièce justificative" accept="application/pdf,image/jpeg,image/png" disabled={busy} className="block w-full text-sm" onChange={(e) => { send(e.target.files?.[0]); e.target.value = ''; }} />{files.map((f) => <div key={f.id} className="mt-1 flex justify-between text-xs"><span className="truncate">{f.filename}</span><button type="button" className="text-red-700 underline" onClick={() => onChange(files.filter((x) => x.id !== f.id))}>Retirer</button></div>)}</div>;
}
