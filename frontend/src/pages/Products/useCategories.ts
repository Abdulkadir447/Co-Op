/**
 * Product categories for the picker.
 *
 * Categories are records the shop owns (backend 0028), not a fixed list. This
 * hook is deliberately small: fetch on mount, and let the picker create one
 * inline and get it back already in the list, so the product being filled in
 * does not have to be abandoned to go and make a category first.
 */
import { useCallback, useEffect, useState } from 'react';
import { useApiClient, ApiError } from '../../services/api/client';

export interface Category {
  id: number;
  name: string;
  color: string | null;
  position: number;
  archived: boolean;
  product_count: number;
}

interface ListResponse {
  categories: Category[];
}

export function useCategories(enabled = true) {
  const api = useApiClient();
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<ListResponse>('/categories');
      setCategories(res.data.categories);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load categories.');
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  /**
   * Create a category and return it, or null if the name was refused.
   *
   * A duplicate is not an error worth a red toast: the shop typed a name that
   * already exists, so the useful answer is the existing category, and the form
   * can just select it.
   */
  const create = useCallback(
    async (name: string): Promise<Category | null> => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      try {
        const res = await api.post<Category>('/categories', { name: trimmed });
        setCategories((prev) => [...prev, res.data]);
        return res.data;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          const existing = categories.find(
            (c) => c.name.toLowerCase() === trimmed.toLowerCase(),
          );
          if (existing) return existing;
          await load();
          return null;
        }
        setError(err instanceof ApiError ? err.message : 'Could not create that category.');
        return null;
      }
    },
    [api, categories, load],
  );

  return { categories, loading, error, reload: load, create };
}
