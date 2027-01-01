// Routeur compatible Express (sous-ensemble utilisé par l'API) exécuté dans le navigateur.
type Handler = (req: any, res: any, next: (err?: any) => void) => any;
interface Layer { method: string | null; keys: string[]; re: RegExp | null; handlers: Handler[] }

function compile(path: string) {
  const keys: string[] = [];
  const src = path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:(\w+)/g, (_m, k) => { keys.push(k); return '([^/]+)'; });
  return { keys, re: new RegExp(`^${src}/?$`) };
}

export class RouterImpl {
  layers: Layer[] = [];
  private add(method: string | null, path: string | Handler, handlers: Handler[]) {
    if (typeof path === 'function') { this.layers.push({ method, keys: [], re: null, handlers: [path, ...handlers] }); return this; }
    const { keys, re } = compile(path);
    this.layers.push({ method, keys, re, handlers });
    return this;
  }
  get(p: any, ...h: Handler[]) { return this.add('GET', p, h); }
  post(p: any, ...h: Handler[]) { return this.add('POST', p, h); }
  put(p: any, ...h: Handler[]) { return this.add('PUT', p, h); }
  delete(p: any, ...h: Handler[]) { return this.add('DELETE', p, h); }
  use(...h: any[]) {
    const fns = h.flat().filter((x) => typeof x === 'function' || x instanceof RouterImpl);
    for (const f of fns) this.layers.push({ method: null, keys: [], re: null, handlers: [f instanceof RouterImpl ? f.handle : f] });
    return this;
  }
  /** Exécute la chaîne ; next(err) remonte l'erreur. Résout quand la réponse est terminée ou que rien ne correspond. */
  handle = (req: any, res: any, done: (err?: any) => void) => {
    let i = 0;
    const next = (err?: any): any => {
      if (res.finished) return;
      if (err) return done(err);
      while (i < this.layers.length) {
        const l = this.layers[i++];
        if (l.method && l.method !== req.method) continue;
        if (l.re) {
          const m = req.path.match(l.re);
          if (!m) continue;
          req.params = Object.fromEntries(l.keys.map((k, j) => [k, decodeURIComponent(m[j + 1])]));
        }
        let k = 0;
        const step = (e?: any): any => {
          if (e) return done(e);
          if (k >= l.handlers.length) return next();
          const h = l.handlers[k++];
          try { const r = h(req, res, step); if (r && typeof r.catch === 'function') r.catch(done); } catch (x) { done(x); }
        };
        return step();
      }
      done();
    };
    next();
  };
}
export function Router() { return new RouterImpl(); }
const express: any = () => { throw new Error('express() indisponible en mode autonome'); };
express.Router = Router;
export default express;
export type Request = any; export type Response = any; export type NextFunction = any; export type RequestHandler = any;
