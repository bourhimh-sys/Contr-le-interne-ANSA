// Accès à tous les écrans de gestion du Store, aussi présents dans le menu.
import { Link } from 'react-router-dom';
import { useApp } from '../../../lib/hooks';
import { Card } from '../../../components/ui';
import { OLD_TABS } from '../tabs';
export default function Advanced() {
  const { can } = useApp();
  return <Card title="Gestion complète du Store"><p className="mb-3 text-sm text-ink-700">Commandes, inventaires, transferts, retours, rentabilité et paramètres. Ces écrans utilisent le même stock et les mêmes données que les rubriques quotidiennes. Ils figurent aussi dans le menu, sous « Store : gestion complète ».</p><ul className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">{OLD_TABS.filter((t) => t.any.some(can)).map((t) => <li key={t.key}><Link className="text-brand-700 underline" to={`/store/${t.key}`}>{t.label}</Link></li>)}</ul></Card>;
}
