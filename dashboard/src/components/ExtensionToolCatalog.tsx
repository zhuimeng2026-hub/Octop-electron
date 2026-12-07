import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Tag,
} from "antd";
import { useTranslation } from "react-i18next";

import { invokeExtensionTool, listExtensionTools } from "../api/extensions";
import type {
  ExternalAppEntry,
  ExternalAppInvokeResult,
  ExternalAppTool,
} from "../utils/desktopBridge";
import styles from "./ExtensionToolCatalog.module.less";

/** One JSON-Schema property the simple form generator understands. */
type SchemaType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "array"
  | "object"
  | "null";

interface ToolProperty {
  type?: SchemaType | SchemaType[];
  enum?: unknown[];
  description?: string;
  title?: string;
}

function isComplex(prop: ToolProperty | undefined): boolean {
  if (!prop) return false;
  const type = Array.isArray(prop.type)
    ? prop.type.find((t) => t !== "null")
    : prop.type;
  // object -> no form; array is a comma-separated text field (handled below).
  return type === "object";
}

/** The property type, ignoring a nullable union. */
function simpleType(prop: ToolProperty | undefined): SchemaType | undefined {
  if (!prop) return undefined;
  if (Array.isArray(prop.type)) return prop.type.find((t) => t !== "null");
  return prop.type;
}

/** Read `properties` from a tool's inputSchema, or {} when absent. */
function toolProperties(tool: ExternalAppTool): Record<string, ToolProperty> {
  const schema = tool.inputSchema;
  if (!schema || typeof schema !== "object") return {};
  const properties = (schema as Record<string, unknown>).properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  )
    return {};
  const result: Record<string, ToolProperty> = {};
  for (const [name, value] of Object.entries(
    properties as Record<string, unknown>,
  )) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      result[name] = value as ToolProperty;
    }
  }
  return result;
}

/** A generated form value for one property. */
type FieldValue = string | number | boolean | undefined;

/** Build the payload from the form state, coercing by schema type. */
function buildPayload(
  tool: ExternalAppTool,
  values: Record<string, FieldValue>,
): Record<string, unknown> {
  const props = toolProperties(tool);
  const payload: Record<string, unknown> = {};
  for (const [name, prop] of Object.entries(props)) {
    const value = values[name];
    if (value === undefined || value === "") continue;
    const type = simpleType(prop);
    if (type === "number" || type === "integer") {
      const numeric = Number(value);
      if (!Number.isNaN(numeric)) payload[name] = numeric;
    } else if (type === "boolean") {
      payload[name] = value === true || value === "true";
    } else if (type === "array") {
      payload[name] = String(value)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    } else {
      payload[name] = value;
    }
  }
  return payload;
}

/**
 * Generic tool catalog for one MCP-backed external application.
 *
 * The tool list, names and argument schemas all come from the server. The
 * component deliberately knows nothing about any specific application.
 */
export default function ExtensionToolCatalog({
  entry,
}: {
  entry: ExternalAppEntry;
}) {
  const { t } = useTranslation();
  const [tools, setTools] = useState<ExternalAppTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [values, setValues] = useState<
    Record<string, Record<string, FieldValue>>
  >({});
  const [longTask, setLongTask] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<ExternalAppInvokeResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    listExtensionTools(entry.id)
      .then((list) => {
        if (!cancelled) setTools(list);
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : String(reason));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entry.id]);

  const setValue = useCallback(
    (toolName: string, field: string, value: FieldValue) => {
      setValues((current) => ({
        ...current,
        [toolName]: { ...(current[toolName] ?? {}), [field]: value },
      }));
    },
    [],
  );

  const invoke = useCallback(
    async (tool: ExternalAppTool) => {
      setBusy(tool.name);
      setResult(null);
      try {
        const payload = buildPayload(tool, values[tool.name] ?? {});
        const outcome = await invokeExtensionTool(
          entry.id,
          tool.name,
          payload,
          longTask,
        );
        setResult(outcome);
      } catch (reason) {
        setResult({
          ok: false,
          code: "INTERNAL",
          message: reason instanceof Error ? reason.message : String(reason),
        });
      } finally {
        setBusy(null);
      }
    },
    [entry.id, longTask, values],
  );

  if (loading) {
    return <div className={styles.catalog}>{t("loading", "加载中…")}</div>;
  }
  if (error) {
    return (
      <div className={styles.catalog}>
        <Alert type="error" showIcon message={error} />
      </div>
    );
  }
  if (tools.length === 0) {
    return (
      <div className={styles.catalog}>
        <Alert
          type="info"
          showIcon
          message={t("extension.noTools", "该扩展没有提供任何工具")}
        />
      </div>
    );
  }

  return (
    <div className={styles.catalog}>
      {tools.map((tool) => {
        const props = toolProperties(tool);
        const toolValues = values[tool.name] ?? {};
        const complex = Object.values(props).some(isComplex);
        return (
          <div
            className={styles.tool}
            key={tool.name}
            data-testid={`tool-${tool.name}`}
          >
            <div className={styles.toolHeader}>
              <strong>{tool.name}</strong>
              {tool.description ? (
                <span className={styles.desc}>{tool.description}</span>
              ) : null}
            </div>
            {complex ? (
              <Alert
                type="warning"
                showIcon
                message={t(
                  "extension.complexParams",
                  "该工具需要复杂参数，暂不支持在此调用",
                )}
              />
            ) : (
              <Space direction="vertical" className={styles.form}>
                {Object.entries(props).map(([name, prop]) => {
                  const label = prop.title || name;
                  const value = toolValues[name];
                  if (Array.isArray(prop.enum)) {
                    return (
                      <label key={name} className={styles.field}>
                        <span>{label}</span>
                        <Select
                          data-testid={`field-${tool.name}-${name}`}
                          value={
                            value === undefined ? undefined : String(value)
                          }
                          placeholder={t("extension.select", "请选择")}
                          onChange={(next) => setValue(tool.name, name, next)}
                          options={prop.enum.map((option) => ({
                            label: String(option),
                            value: String(option),
                          }))}
                        />
                      </label>
                    );
                  }
                  const type = simpleType(prop);
                  if (type === "boolean") {
                    return (
                      <label key={name} className={styles.field}>
                        <span>{label}</span>
                        <Switch
                          data-testid={`field-${tool.name}-${name}`}
                          checked={value === true}
                          onChange={(next) => setValue(tool.name, name, next)}
                        />
                      </label>
                    );
                  }
                  if (type === "number" || type === "integer") {
                    return (
                      <label key={name} className={styles.field}>
                        <span>{label}</span>
                        <InputNumber
                          data-testid={`field-${tool.name}-${name}`}
                          value={typeof value === "number" ? value : undefined}
                          onChange={(next) =>
                            setValue(tool.name, name, next ?? undefined)
                          }
                        />
                      </label>
                    );
                  }
                  return (
                    <label key={name} className={styles.field}>
                      <span>{label}</span>
                      <Input
                        data-testid={`field-${tool.name}-${name}`}
                        value={typeof value === "string" ? value : ""}
                        placeholder={
                          type === "array"
                            ? t("extension.arrayHint", "逗号分隔")
                            : ""
                        }
                        onChange={(event) =>
                          setValue(tool.name, name, event.target.value)
                        }
                      />
                    </label>
                  );
                })}
              </Space>
            )}
            <Button
              type="primary"
              data-testid={`invoke-${tool.name}`}
              loading={busy === tool.name}
              disabled={complex}
              onClick={() => void invoke(tool)}
            >
              {t("extension.invoke", "调用")}
            </Button>
          </div>
        );
      })}
      <div className={styles.longTask}>
        <Switch
          checked={longTask}
          onChange={setLongTask}
          data-testid="extension-long-task"
        />
        <span>{t("extension.longTask", "长任务（最长 1 小时）")}</span>
      </div>
      {result ? (
        <pre className={styles.result} data-testid="extension-result">
          {safeJson(result)}
        </pre>
      ) : null}
      {result && !result.ok ? (
        <Tag color="red">{result.code || "INTERNAL"}</Tag>
      ) : null}
    </div>
  );
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
