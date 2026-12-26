/**
 * Settings → Categories.
 *
 * The shop names its own shelves. Nothing here is a fixed list, and nothing is
 * deleted from under a product: a category in use can be archived (it keeps
 * labelling the products that carry it and disappears from the picker), and
 * deleting is only offered while nothing points at it.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Input, Popconfirm, Space, Table, Tag, Typography } from 'antd';
import type { MessageInstance } from 'antd/es/message/interface';
import type { ColumnsType } from 'antd/es/table';
import { DeleteOutlined, InboxOutlined, PlusOutlined, UndoOutlined } from '@ant-design/icons';
import { CoopButton, CoopCard } from '../../../components/ui';
import { useCoopTheme } from '../../../theme-provider';
import { spacing, type } from '../../../theme';
import { useApiClient, ApiError } from '../../../services/api/client';
import { useCategories, type Category } from '../../Products/useCategories';

const CategoriesSection: React.FC<{ messageApi: MessageInstance }> = ({ messageApi }) => {
  const api = useApiClient();
  const { colors } = useCoopTheme();
  const { categories, loading, reload } = useCategories();
  const [archived, setArchived] = useState<Category[]>([]);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  // Renaming in place: the row turns into an input rather than opening a modal
  // for a one-word change.
  const [renaming, setRenaming] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const loadArchived = useCallback(async () => {
    try {
      const r = await api.get<{ categories: Category[] }>('/categories', {
        params: { include_archived: true },
      });
      setArchived(r.data.categories.filter((c) => c.archived));
    } catch {
      // Archived rows are a detail; failing to list them must not blank the
      // whole screen, so this stays silent and the active list still shows.
    }
  }, [api]);

  useEffect(() => {
    void loadArchived();
  }, [loadArchived]);

  const describe = (e: unknown, fallback: string) =>
    e instanceof ApiError ? e.message : fallback;

  const add = async () => {
    const name = newName.trim();
    if (!name) return;
    setBusy(true);
    try {
      await api.post('/categories', { name });
      setNewName('');
      await reload();
      messageApi.success(`Added “${name}”.`);
    } catch (e) {
      messageApi.error(describe(e, 'Could not add that category.'));
    } finally {
      setBusy(false);
    }
  };

  const rename = async (category: Category) => {
    const name = renameValue.trim();
    setRenaming(null);
    if (!name || name === category.name) return;
    setBusy(true);
    try {
      await api.patch(`/categories/${category.id}`, { name });
      await reload();
      // A rename also rewrites the label on its products, so the message says
      // so — otherwise it looks like only the picker changed.
      messageApi.success(
        category.product_count > 0
          ? `Renamed to “${name}” on ${category.product_count} product(s) too.`
          : `Renamed to “${name}”.`,
      );
    } catch (e) {
      messageApi.error(describe(e, 'Could not rename that category.'));
    } finally {
      setBusy(false);
    }
  };

  const setArchivedState = async (category: Category, value: boolean) => {
    setBusy(true);
    try {
      await api.patch(`/categories/${category.id}`, { archived: value });
      await Promise.all([reload(), loadArchived()]);
      messageApi.success(value ? `“${category.name}” archived.` : `“${category.name}” restored.`);
    } catch (e) {
      messageApi.error(describe(e, 'Could not update that category.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (category: Category) => {
    setBusy(true);
    try {
      await api.delete(`/categories/${category.id}`);
      await reload();
      messageApi.success(`Deleted “${category.name}”.`);
    } catch (e) {
      // 409 means products still point at it; the server's message already
      // names archiving as the way out, so show it rather than a generic error.
      messageApi.error(describe(e, 'Could not delete that category.'));
    } finally {
      setBusy(false);
    }
  };

  const columns: ColumnsType<Category> = [
    {
      title: 'Category',
      dataIndex: 'name',
      render: (_: unknown, row) =>
        renaming === row.id ? (
          <Input
            size="small"
            autoFocus
            value={renameValue}
            maxLength={100}
            onChange={(e) => setRenameValue(e.target.value)}
            onPressEnter={() => void rename(row)}
            onBlur={() => void rename(row)}
          />
        ) : (
          <Space>
            <span
              aria-hidden
              style={{
                width: 10,
                height: 10,
                borderRadius: 3,
                display: 'inline-block',
                background: row.color ?? colors.primary,
              }}
            />
            <span>{row.name}</span>
          </Space>
        ),
    },
    {
      title: 'Products',
      dataIndex: 'product_count',
      width: 110,
      render: (count: number) => (count === 0 ? '—' : count),
    },
    {
      title: '',
      key: 'actions',
      width: 210,
      render: (_: unknown, row) => (
        <Space size={4}>
          <CoopButton
            size="sm"
            type="text"
            disabled={busy}
            onClick={() => {
              setRenaming(row.id);
              setRenameValue(row.name);
            }}
          >
            Rename
          </CoopButton>
          <CoopButton
            size="sm"
            type="text"
            icon={<InboxOutlined />}
            disabled={busy}
            onClick={() => void setArchivedState(row, true)}
          >
            Archive
          </CoopButton>
          {/* Deleting is only offered when nothing uses the category. The
              server refuses either way; hiding it avoids an error the shop
              cannot act on. */}
          {row.product_count === 0 && (
            <Popconfirm
              title={`Delete “${row.name}”?`}
              okText="Delete"
              cancelText="Keep"
              onConfirm={() => void remove(row)}
            >
              <CoopButton size="sm" type="text" danger icon={<DeleteOutlined />} disabled={busy}>
                Delete
              </CoopButton>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        Categories
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: spacing.md }}>
        Group your products — electronics, food, drinks, whatever your shelves are
        called. You can also add one while creating a product.
      </Typography.Paragraph>

      <CoopCard>
        <Space.Compact style={{ width: '100%', marginBottom: spacing.md }}>
          <Input
            placeholder="e.g. Beverages"
            value={newName}
            maxLength={100}
            onChange={(e) => setNewName(e.target.value)}
            onPressEnter={() => void add()}
          />
          <CoopButton
            type="primary"
            icon={<PlusOutlined />}
            loading={busy}
            disabled={!newName.trim()}
            onClick={() => void add()}
          >
            Add
          </CoopButton>
        </Space.Compact>

        <Table
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={categories}
          pagination={false}
          locale={{
            emptyText: (
              <div style={{ padding: '18px 0', ...type.body }}>
                No categories yet. Add one above, or while creating a product.
              </div>
            ),
          }}
        />
      </CoopCard>

      {archived.length > 0 && (
        <div style={{ marginTop: spacing.md }}>
          <Typography.Title level={5}>Archived</Typography.Title>
          <Typography.Paragraph type="secondary" style={{ fontSize: 13 }}>
            Hidden from the picker. Products that already use them keep their label.
          </Typography.Paragraph>
          <Space direction="vertical" style={{ width: '100%' }} size={6}>
            {archived.map((c) => (
              <Space key={c.id} style={{ justifyContent: 'space-between', width: '100%' }}>
                <Space>
                  <Tag>{c.name}</Tag>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {c.product_count} product(s)
                  </Typography.Text>
                </Space>
                <CoopButton
                  size="sm"
                  type="text"
                  icon={<UndoOutlined />}
                  disabled={busy}
                  onClick={() => void setArchivedState(c, false)}
                >
                  Restore
                </CoopButton>
              </Space>
            ))}
          </Space>
        </div>
      )}

      <Alert
        style={{ marginTop: spacing.md }}
        type="info"
        showIcon
        message="Renaming updates the products in that category"
        description="Your reports and reprinted invoices follow the new name. Archiving keeps the label on existing products and only hides the category from the picker."
      />
    </div>
  );
};

export default CategoriesSection;
