import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Drawer,
  Form,
  Modal,
  Input,
  Popconfirm,
  Select,
  Space,
  Tooltip,
} from "antd";
import { FolderOpen, Play, Plus, Trash2, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";

import { listExternalApps } from "../api/externalApps";
import { useExternalApps } from "../hooks/useExternalApps";
import { message } from "../utils/antdMessage";
import { getDesktopBridge } from "../utils/desktopBridge";
import type {
  ExternalAppConfig,
  ExternalAppEntry,
  ExternalAppKind,
} from "../utils/desktopBridge";
import ExtensionDiagnostics from "./ExtensionDiagnostics";
import ExtensionToolCatalog from "./ExtensionToolCatalog";
import ExternalAppPresets from "./ExternalAppPresets";
import OutputDirectorySetting from "./OutputDirectorySetting";
import styles from "./ExternalAppsDrawer.module.less";

/**
 * Configuration drawer for the external applications.
 *
 * Every entry is edited here: the name, how it is reached (CLI or MCP), the
 * application directory, the command and its arguments. The shell validates
 * the result and reports why an entry cannot be used.
 */
export default function ExternalAppsDrawer({
  open,
  onClose,
  entries: entriesProp,
  loading: loadingProp,
  onRun,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  /** Pre-loaded list. The drawer loads its own when this is omitted. */
  entries?: ExternalAppEntry[];
  loading?: boolean;
  /** Run an entry. The drawer only offers the button when this is given. */
  onRun?: (entry: ExternalAppEntry) => void | Promise<void>;
  /**
   * Called after a save or a remove.
   *
   * The sidebar owns the list, so it has to learn about the change — the
   * drawer's own copy would otherwise go stale.
   */
  onChanged?: (entries: ExternalAppEntry[]) => void;
}) {
  const { t } = useTranslation();
  const controlled = entriesProp !== undefined;
  const self = useExternalApps({ enabled: !controlled });
  const entries = entriesProp ?? self.entries;
  const loading = loadingProp ?? self.loading;
  const { save, remove, refresh: refreshOwn } = self;
  const [form] = Form.useForm<ExternalAppFormValues>();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [catalogEntry, setCatalogEntry] = useState<ExternalAppEntry | null>(
    null,
  );
  const [diagnosticsEntry, setDiagnosticsEntry] =
    useState<ExternalAppEntry | null>(null);

  const kind = Form.useWatch("kind", form) as ExternalAppKind | undefined;

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      form.resetFields();
    }
  }, [open, form]);

  /**
   * Reload the list after something outside this drawer changed it.
   *
   * The one-click preset block writes through its own path, so the drawer
   * has to re-read the entries — otherwise a freshly configured application
   * is missing from the list it just reports as saved. In controlled mode
   * the parent owns the list: the drawer cannot load it on its own, so it
   * says what it saw and lets the parent refresh.
   */
  const reloadEntries = useCallback(async () => {
    if (!controlled) {
      await refreshOwn();
      return;
    }
    onChanged?.(await listExternalApps());
  }, [controlled, onChanged, refreshOwn]);

  const startCreate = useCallback(() => {
    setEditingId(null);
    form.setFieldsValue({
      name: "",
      kind: "cli",
      path: "",
      command: "",
      argsText: "",
      description: "",
    });
  }, [form]);

  const startEdit = useCallback(
    (entry: ExternalAppEntry) => {
      setEditingId(entry.id);
      form.setFieldsValue({
        name: entry.name,
        kind: entry.kind,
        path: entry.path,
        command: entry.command,
        argsText: entry.args.join(" "),
        description: entry.description ?? "",
      });
    },
    [form],
  );

  const handlePickFolder = useCallback(async () => {
    const bridge = getDesktopBridge();
    if (!bridge) {
      message.error(t("externalApps.notSupported"));
      return;
    }
    const picked = await bridge.openDirectoryPicker();
    if (!picked) return;
    form.setFieldValue("path", picked);
    // Re-validate right away so the user sees why a folder is unusable
    // before they save the entry.
    try {
      const validation = await bridge.externalApps?.validate(picked);
      if (validation && !validation.ok) {
        message.warning(validation.message);
      }
    } catch {
      // A failed pre-check must not block saving — the shell validates again.
    }
  }, [form, t]);

  const handleSubmit = useCallback(async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      const entry: ExternalAppConfig = {
        id: editingId ?? "",
        name: values.name.trim(),
        kind: values.kind,
        path: values.path.trim(),
        command: values.command.trim(),
        args: parseArgs(values.argsText),
        cwd: null,
        description: values.description?.trim() || null,
        enabled: true,
      };
      const next = await save(entry);
      onChanged?.(next);
      const saved = next.find((item) => item.name === entry.name);
      if (saved && !saved.validation.ok) {
        message.warning(saved.validation.message);
      } else {
        message.success(t("externalApps.saved"));
      }
      form.resetFields();
      setEditingId(null);
    } catch (error) {
      if (isFormValidationError(error)) return;
      message.error(
        error instanceof Error ? error.message : t("externalApps.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  }, [editingId, form, save, t]);

  const handleRemove = useCallback(
    async (id: string) => {
      try {
        const next = await remove(id);
        onChanged?.(next);
        message.success(t("externalApps.removed"));
        if (editingId === id) startCreate();
      } catch (error) {
        message.error(
          error instanceof Error
            ? error.message
            : t("externalApps.removeFailed"),
        );
      }
    },
    [editingId, onChanged, remove, startCreate, t],
  );

  const rows = useMemo(() => entries, [entries]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={520}
      title={t("externalApps.drawerTitle", "外部应用")}
      extra={
        <Button
          type="primary"
          icon={<Plus size={14} />}
          onClick={() => void handleSubmit()}
          loading={saving}
        >
          {editingId
            ? t("externalApps.saveChanges", "保存修改")
            : t("externalApps.add", "添加")}
        </Button>
      }
    >
      <Alert
        type="info"
        showIcon
        className={styles.hint}
        message={t(
          "externalApps.hint",
          "外部应用保存在本机配置中，路径由你选择，不会上传到服务器。",
        )}
      />

      <div className={styles.presets}>
        <ExternalAppPresets onConfigured={() => void reloadEntries()} />
      </div>

      {/* The output directory belongs here: this is where the user points the
          shell at the tools that write their results. */}
      <div className={styles.outputDirectory}>
        <OutputDirectorySetting />
      </div>

      <div className={styles.list}>
        {loading ? (
          <div className={styles.empty}>
            {t("externalApps.loading", "加载中…")}
          </div>
        ) : rows.length === 0 ? (
          <div className={styles.empty}>
            {t("externalApps.empty", "尚未配置外部应用")}
          </div>
        ) : (
          rows.map((entry) => (
            <div
              key={entry.id}
              className={`${styles.entry} ${
                entry.validation.ok ? "" : styles.entryBroken
              }`}
              onClick={() => startEdit(entry)}
            >
              <div className={styles.entryMain}>
                <div className={styles.entryName}>{entry.name}</div>
                <div className={styles.entryMeta}>
                  <span className={styles.entryKind}>
                    {entry.kind === "mcp"
                      ? t("externalApps.kindMcp", "MCP")
                      : t("externalApps.kindCli", "CLI")}
                  </span>
                  <span className={styles.entryPath}>{entry.path}</span>
                </div>
                {!entry.validation.ok ? (
                  <div className={styles.entryError}>
                    {entry.validation.message}
                  </div>
                ) : null}
              </div>
              <Space size={4}>
                {entry.kind === "mcp" ? (
                  <Tooltip title={t("extension.testConnection", "测试连接")}>
                    <Button
                      type="text"
                      size="small"
                      aria-label={t("extension.testConnection", "测试连接")}
                      onClick={(e) => {
                        e.stopPropagation();
                        setDiagnosticsEntry(entry);
                      }}
                    >
                      {t("extension.test", "测试")}
                    </Button>
                  </Tooltip>
                ) : null}
                {entry.kind === "mcp" ? (
                  <Tooltip title={t("extension.viewTools", "查看工具")}>
                    <Button
                      type="text"
                      size="small"
                      icon={<Wrench size={14} />}
                      aria-label={t("extension.viewTools", "查看工具")}
                      onClick={(e) => {
                        e.stopPropagation();
                        setCatalogEntry(entry);
                      }}
                    />
                  </Tooltip>
                ) : null}
                {onRun ? (
                  <Tooltip title={t("externalApps.run", "运行")}>
                    <Button
                      type="text"
                      size="small"
                      icon={<Play size={14} />}
                      aria-label={t("externalApps.run", "运行")}
                      disabled={!entry.validation.ok}
                      onClick={(e) => {
                        e.stopPropagation();
                        void onRun(entry);
                      }}
                    />
                  </Tooltip>
                ) : null}
                <Popconfirm
                  title={t(
                    "externalApps.removeConfirm",
                    "确定删除该外部应用？",
                  )}
                  okText={t("externalApps.confirm", "确定")}
                  cancelText={t("externalApps.cancel", "取消")}
                  onConfirm={(e) => {
                    e?.stopPropagation();
                    void handleRemove(entry.id);
                  }}
                  onCancel={(e) => e?.stopPropagation()}
                >
                  <Button
                    type="text"
                    danger
                    size="small"
                    icon={<Trash2 size={14} />}
                    aria-label={t("externalApps.remove", "删除")}
                    onClick={(e) => e.stopPropagation()}
                  />
                </Popconfirm>
              </Space>
            </div>
          ))
        )}
      </div>

      <Form
        form={form}
        layout="vertical"
        className={styles.form}
        initialValues={{
          name: "",
          kind: "cli",
          path: "",
          command: "",
          argsText: "",
          description: "",
        }}
      >
        <Form.Item
          name="name"
          label={t("externalApps.fieldName", "名称")}
          rules={[
            {
              required: true,
              message: t("externalApps.nameRequired", "请填写名称"),
            },
          ]}
        >
          <Input
            placeholder={t("externalApps.namePlaceholder", "例如：胶囊影厂")}
            maxLength={60}
          />
        </Form.Item>

        <Form.Item
          name="kind"
          label={t("externalApps.fieldKind", "调用方式")}
          rules={[{ required: true }]}
        >
          <Select
            options={[
              {
                value: "cli",
                label: t("externalApps.kindCli", "CLI"),
              },
              {
                value: "mcp",
                label: t("externalApps.kindMcp", "MCP"),
              },
            ]}
          />
        </Form.Item>

        <Form.Item
          name="path"
          label={t("externalApps.fieldPath", "应用目录")}
          rules={[
            {
              required: true,
              message: t("externalApps.pathRequired", "请选择应用目录"),
            },
          ]}
        >
          <Input
            placeholder={t("externalApps.pathPlaceholder", "应用所在目录")}
            addonAfter={
              <Tooltip title={t("externalApps.pickFolder", "选择目录")}>
                <Button
                  type="text"
                  size="small"
                  icon={<FolderOpen size={14} />}
                  onClick={() => void handlePickFolder()}
                />
              </Tooltip>
            }
          />
        </Form.Item>

        <Form.Item
          name="command"
          label={
            kind === "mcp"
              ? t("externalApps.fieldMcpCommand", "MCP 启动命令")
              : t("externalApps.fieldCommand", "启动命令")
          }
          extra={
            kind === "mcp"
              ? t(
                  "externalApps.commandHintMcp",
                  "填写启动 MCP 服务的命令，例如：.venv/Scripts/python.exe scripts/rea_video_mcp.py",
                )
              : t(
                  "externalApps.commandHint",
                  "可填绝对路径，或相对应用目录的命令名，例如：run.sh",
                )
          }
          rules={[
            {
              required: true,
              message: t("externalApps.commandRequired", "请填写启动命令"),
            },
          ]}
        >
          <Input
            placeholder={t("externalApps.commandPlaceholder", "启动命令")}
          />
        </Form.Item>

        <Form.Item
          name="argsText"
          label={t("externalApps.fieldArgs", "参数")}
          extra={t("externalApps.argsHint", "以空格分隔，多个参数用引号包裹")}
        >
          <Input placeholder={t("externalApps.argsPlaceholder", "参数")} />
        </Form.Item>

        <Form.Item
          name="description"
          label={t("externalApps.fieldDescription", "备注")}
        >
          <Input.TextArea
            rows={2}
            maxLength={200}
            placeholder={t("externalApps.descriptionPlaceholder", "备注")}
          />
        </Form.Item>

        <Space>
          <Button
            type="primary"
            loading={saving}
            onClick={() => void handleSubmit()}
          >
            {editingId
              ? t("externalApps.saveChanges", "保存修改")
              : t("externalApps.add", "添加")}
          </Button>
          <Button onClick={startCreate}>
            {t("externalApps.reset", "重置")}
          </Button>
        </Space>
      </Form>
      <Modal
        open={diagnosticsEntry !== null}
        onCancel={() => setDiagnosticsEntry(null)}
        footer={null}
        width={640}
        title={t("extension.diagnostics", "连接诊断")}
        destroyOnClose
      >
        {diagnosticsEntry ? (
          <ExtensionDiagnostics entry={diagnosticsEntry} />
        ) : null}
      </Modal>
      <Modal
        open={catalogEntry !== null}
        onCancel={() => setCatalogEntry(null)}
        footer={null}
        width={640}
        title={t("extension.toolCatalog", "工具目录")}
        destroyOnClose
      >
        {catalogEntry ? <ExtensionToolCatalog entry={catalogEntry} /> : null}
      </Modal>
    </Drawer>
  );
}

interface ExternalAppFormValues {
  name: string;
  kind: ExternalAppKind;
  path: string;
  command: string;
  argsText?: string;
  description?: string;
}

/**
 * Split an argument string into arguments.
 *
 * Double quotes keep a group together, so `--flag "two words"` becomes two
 * arguments.
 */
export function parseArgs(text: string | undefined): string[] {
  if (!text) return [];
  const args: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of text) {
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) args.push(current);
  return args;
}

/** True when the thrown value is an antd form validation error. */
function isFormValidationError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errorFields" in error;
}
