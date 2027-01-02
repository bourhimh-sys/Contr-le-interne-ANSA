// Sous-sections du Store : adresse, intitulé, droits (l'un d'eux suffit) et icône. Sert au menu et à l'aiguillage.
const ic = { box: 'M4 7l8-4 8 4v10l-8 4-8-4V7zm0 0l8 4 8-4M12 11v10' };
/** Gestion complète : commandes, inventaires, transferts, retours, rentabilité, paramètres. */
export const OLD_TABS: { key: string; label: string; title: string; any: string[]; icon: string }[] = [
  { key: 'tableau-detaille', label: 'Tableau de bord détaillé', title: 'Tableau de bord du Store', any: ['store.read'], icon: 'M4 10l1-5h14l1 5M5 10v10h14V10M4 10h16M10 20v-6h4v6' },
  { key: 'espaces', label: 'Espaces de stock', title: 'Les quatre espaces de stock', any: ['store.equip', 'store.stock', 'store.manage', 'store.finance.read', 'store.validate', 'store.purchase'], icon: 'M4 4h7v7H4V4zm9 0h7v7h-7V4zM4 13h7v7H4v-7zm9 0h7v7h-7v-7z' },
  { key: 'catalogue', label: 'Catalogue des produits', title: 'Catalogue des produits', any: ['store.read'], icon: 'M8 4l4 2 4-2 5 4-3 3-1-1v10H7V10l-1 1-3-3 5-4z' },
  { key: 'tailles', label: 'Gestion des tailles', title: 'Gestion des tailles', any: ['store.manage'], icon: 'M3 9h18v6H3V9zm4 0v3m4-3v4m4-4v3m4-3v4' },
  { key: 'stock-detail', label: 'Stock détaillé et alertes', title: 'Gestion du stock', any: ['store.stock', 'store.manage', 'store.purchase', 'store.finance.read', 'store.validate'], icon: ic.box },
  { key: 'mouvements', label: 'Entrées et sorties', title: 'Entrées et sorties de stock', any: ['store.stock', 'store.manage', 'store.finance.read', 'store.validate'], icon: 'M7 4v14m-3-3l3 3 3-3M17 20V6m-3 3l3-3 3 3' },
  { key: 'transferts', label: 'Transferts', title: 'Transferts entre espaces', any: ['store.equip', 'store.stock', 'store.manage', 'store.finance.read', 'store.validate', 'store.purchase'], icon: 'M4 8h13l-3-3m3 3l-3 3M20 16H7l3-3m-3 3l3 3' },
  { key: 'achats', label: 'Achats et fournisseurs', title: 'Achats et fournisseurs', any: ['store.purchase', 'store.finance.read', 'store.validate', 'store.pay', 'store.stock'], icon: 'M3 6h11v10H3V6zm11 4h4l3 3v3h-7v-6zM7 19a2 2 0 100-4 2 2 0 000 4zm10 0a2 2 0 100-4 2 2 0 000 4z' },
  { key: 'historique', label: 'Historique et stock initial', title: 'Historique des achats et stock initial', any: ['store.purchase', 'store.finance.read', 'store.validate', 'store.stock', 'store.manage'], icon: 'M12 8v5l3 2M4 12a8 8 0 108-8 8 8 0 00-7 4M4 4v4h4' },
  { key: 'equipements', label: 'Dotations et restitutions', title: 'Dotations nominatives et restitutions', any: ['store.equip', 'store.manage', 'store.finance.read', 'store.validate'], icon: 'M8 4l4 3 4-3 4 4-3 3v9H7v-9L4 8l4-4zm4 7v5m-2.5-2.5h5' },
  { key: 'ventes-detail', label: 'Caisse, journal et avoirs', title: 'Gestion des ventes', any: ['store.sell', 'store.manage', 'store.finance.read', 'store.validate'], icon: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3zm3 5h6m-6 4h6' },
  { key: 'commandes', label: 'Commandes clients', title: 'Commandes des clients', any: ['store.sell', 'store.manage', 'store.stock', 'store.finance.read'], icon: 'M8 4h8v3H8V4zM6 6H5v14h14V6h-1M9 12l2 2 4-4' },
  { key: 'clients', label: 'Clients', title: 'Clients du Store', any: ['store.manage'], icon: 'M12 11a4 4 0 100-8 4 4 0 000 8zM5 21c0-4 3-7 7-7s7 3 7 7' },
  { key: 'retours', label: 'Retours et échanges', title: 'Retours et échanges', any: ['store.manage', 'store.stock', 'store.finance.read', 'store.validate'], icon: 'M4 9h11a5 5 0 010 10H9M4 9l4-4M4 9l4 4' },
  { key: 'inventaires', label: 'Inventaires', title: 'Inventaires', any: ['store.stock', 'store.manage', 'store.finance.read', 'store.validate'], icon: 'M5 4h14v16H5V4zm3 4h2m2 0h4M8 12h2m2 0h4M8 16h2m2 0h4' },
  { key: 'rentabilite', label: 'Analyse et rentabilité', title: 'Analyse des ventes et rentabilité', any: ['store.finance.read'], icon: 'M4 19h16M6 15l4-5 3 3 5-7' },
  { key: 'rapports', label: 'Rapports et statistiques', title: 'Rapports et statistiques', any: ['store.stock', 'store.manage', 'store.finance.read', 'store.purchase', 'store.validate'], icon: 'M7 3h7l5 5v13H7V3zm7 0v5h5M10 17v-3m3 3v-5m3 5v-2' },
  { key: 'parametres', label: 'Paramètres du Store', title: 'Paramètres du Store', any: ['settings.manage', 'store.manage'], icon: 'M4 7h10m4 0h2M4 17h2m4 0h10M16 9a2 2 0 100-4 2 2 0 000 4zM8 19a2 2 0 100-4 2 2 0 000 4z' },
];
/** Rubriques quotidiennes : tableau de bord, stock et les trois opérations à saisie multiple. */
export const STORE_TABS: typeof OLD_TABS = [
  { key: '', label: 'Tableau de bord', title: 'Tableau de bord du Store', any: ['store.read'], icon: 'M4 10l1-5h14l1 5M5 10v10h14V10M4 10h16M10 20v-6h4v6' },
  { key: 'stock', label: 'Stock', title: 'Stock', any: ['store.read'], icon: ic.box },
  { key: 'approvisionnements', label: 'Approvisionnements', title: 'Approvisionnements', any: ['store.purchase', 'store.finance.read'], icon: 'M3 6h11v10H3V6zm11 4h4l3 3v3h-7v-6zM7 19a2 2 0 100-4 2 2 0 000 4zm10 0a2 2 0 100-4 2 2 0 000 4z' },
  { key: 'ventes', label: 'Ventes', title: 'Ventes', any: ['store.sell', 'store.manage', 'store.finance.read', 'store.validate'], icon: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3zm3 5h6m-6 4h6' },
  { key: 'distributions', label: 'Distributions', title: 'Distributions d’équipements', any: ['store.equip', 'store.manage', 'store.finance.read', 'store.validate'], icon: 'M8 4l4 3 4-3 4 4-3 3v9H7v-9L4 8l4-4zm4 7v5m-2.5-2.5h5' },
];
export const ADVANCED = { key: 'avance', label: 'Gestion complète', title: 'Gestion complète du Store', any: ['settings.manage', 'store.manage', 'store.validate'], icon: '' };
export const storePath = (key: string) => (key ? `/store/${key}` : '/store');
