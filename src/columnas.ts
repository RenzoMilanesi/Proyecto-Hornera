// Cabeceras estilo Excel para las listas: clic en el título ordena y el embudo filtra tildando varios valores.
// Los valores para tildar son los que hay en `filas` (los datos cargados, no lo ya filtrado). Los totales al pie
// suman lo filtrado: usar las filas que `summary` recibe de la tabla, no la lista entera.
import type { ColumnType } from 'antd/es/table';

type Valor = string | number | boolean | null | undefined;
export type Columna<T> = ColumnType<T> & {
  // true filtra por el dataIndex; una función, por lo que devuelve (columnas calculadas o para agrupar valores).
  filtrar?: true | ((f: T) => Valor);
  // Cómo se lee cada valor en el desplegable (por defecto, el valor tal cual o "(vacío)"). Texto, para que el buscador
  // lo encuentre. Recibe también el valor vacío (null), por si tiene nombre (el depto vacío es "INT").
  etiqueta?: (v: Valor) => string;
};

const VACIO = '(vacío)';
const clave = (v: Valor) => (v == null || v === '' ? VACIO : String(v));
const comparar = (a: Valor, b: Valor) => (a == null || a === '' ? 1 : 0) - (b == null || b === '' ? 1 : 0)
  || (typeof a === 'number' && typeof b === 'number' ? a - b : String(a ?? '').localeCompare(String(b ?? ''), 'es', { numeric: true }));

export function excel<T>(columnas: Columna<T>[], filas: readonly T[] | undefined): ColumnType<T>[] {
  return columnas.map(({ filtrar, etiqueta, ...col }) => {
    const campo = typeof col.dataIndex === 'string' ? col.dataIndex : undefined;
    const valor = typeof filtrar === 'function' ? filtrar : campo ? (f: T) => (f as Record<string, Valor>)[campo] : undefined;
    if (!valor) return col; // acciones y columnas calculadas sin filtrar: ni orden ni filtro
    const opciones = new Map<string, Valor>();
    if (filtrar) for (const f of filas ?? []) opciones.set(clave(valor(f)), valor(f));
    return {
      sorter: (a: T, b: T) => comparar(valor(a), valor(b)),
      ...(filtrar && {
        filterSearch: true,
        filters: [...opciones].map(([k, v]) => ({ value: k, text: etiqueta ? etiqueta(v) : k }))
          .sort((a, b) => a.text.localeCompare(b.text, 'es', { numeric: true })),
        onFilter: (v: unknown, f: T) => clave(valor(f)) === v,
      }),
      ...col,
    };
  });
}
