// Réglages et outils de l'ancien module, hors du menu : pour terminer une opération en cours ou un cas rare. Réservé à l'encadrement du Store.
import { Link } from 'react-router-dom';
import { useApp } from '../../../lib/hooks';
import { Card } from '../../../components/ui';
import { OLD_TABS } from '../tabs';
export default function Advanced() {
  const { can } = useApp();
  return <Card title="Réglages et outils avancés"><p className="mb-3 text-sm text-ink-700">Les écrans de l’ancien module restent ici. Ils utilisent le même stock et les mêmes données que les quatre rubriques. Vous n’en avez pas besoin au quotidien.</p><ul className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">{OLD_TABS.filter((t) => t.any.some(can)).map((t) => <li key={t.key}><Link className="text-brand-700 underline" to={`/store/${t.key}`}>{t.label}</Link></li>)}</ul></Card>;
}
