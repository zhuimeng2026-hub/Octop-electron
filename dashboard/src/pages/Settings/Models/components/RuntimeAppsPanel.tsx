import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { Plus } from "lucide-react";
import { message } from "@/utils/antdMessage";
import {
  runtimeAppsApi,
  type RuntimeAppConfig,
} from "../../../../api/modules/runtimeApps";
import {
  isEmbeddingModel,
  isRerankModel,
  providerHasCredential,
  type ProviderRow,
} from "../useProviders";

const { Text } = Typography;
type RuntimeAppForm = Omit<RuntimeAppConfig, "allowed_user_ids"> & {
  allowed_user_ids: string;
};

export function RuntimeAppsPanel({ providers }: { providers: ProviderRow[] }) {
  const { t } = useTranslation();
  const [apps, setApps] = useState<RuntimeAppConfig[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<RuntimeAppConfig | null>(null);
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm<RuntimeAppForm>();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await runtimeAppsApi.get();
      if (!result || !Array.isArray(result.apps))
        throw new Error("Invalid response");
      setApps(result.apps);
    } catch {
      message.error(t("runtimeApps.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setCreating(true);
    form.resetFields();
    form.setFieldsValue({
      enabled: false,
      allowed_user_ids: "",
    } as RuntimeAppForm);
  };

  const openEdit = (row: RuntimeAppConfig) => {
    setEditing(row);
    setCreating(false);
    form.setFieldsValue({
      ...row,
      allowed_user_ids: row.allowed_user_ids.join(", "),
    });
  };

  const saveRow = async () => {
    if (!apps) return;
    let values: RuntimeAppForm;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const allowedText = values.allowed_user_ids.trim();
    const allowedIds = allowedText
      ? allowedText.split(",").map((value) => Number(value.trim()))
      : [];
    const nextRow: RuntimeAppConfig = {
      app_id: values.app_id.trim(),
      enabled: values.enabled,
      provider_name: values.provider_name,
      model: values.model,
      max_tokens: values.max_tokens,
      timeout_ms: values.timeout_ms,
      allowed_user_ids: allowedIds,
    };
    const nextApps = creating
      ? [...apps, nextRow]
      : apps.map((row) => (row.app_id === editing?.app_id ? nextRow : row));
    setSaving(true);
    try {
      const result = await runtimeAppsApi.save(nextApps);
      if (!result || !Array.isArray(result.apps))
        throw new Error("Invalid response");
      setApps(result.apps);
      setCreating(false);
      setEditing(null);
      message.success(t("runtimeApps.saved"));
    } catch {
      message.error(t("runtimeApps.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const chatProviders = providers.filter((provider) => {
    if (
      !provider.enabled ||
      provider.kind !== "openai" ||
      !providerHasCredential(provider) ||
      !provider.base_url?.startsWith("https://")
    )
      return false;
    return provider.models.some(
      (model) =>
        model.enabled &&
        model.api_mode !== "responses" &&
        !isEmbeddingModel(model) &&
        !isRerankModel(model),
    );
  });
  const providerByName = new Map(
    chatProviders.map((provider) => [provider.name, provider]),
  );
  const isOpen = creating || editing !== null;

  return (
    <Card
      title={t("runtimeApps.title")}
      extra={
        <Button
          type="primary"
          icon={<Plus size={14} />}
          onClick={openCreate}
          disabled={!apps}
        >
          {t("runtimeApps.add")}
        </Button>
      }
    >
      <Text type="secondary" style={{ display: "block", marginBottom: 12 }}>
        {t("runtimeApps.description")}
      </Text>
      <Table<RuntimeAppConfig>
        rowKey="app_id"
        loading={loading}
        dataSource={apps ?? []}
        pagination={false}
        columns={[
          { title: t("runtimeApps.appId"), dataIndex: "app_id" },
          {
            title: t("runtimeApps.enabled"),
            dataIndex: "enabled",
            render: (enabled: boolean) =>
              enabled ? (
                <Tag color="green">{t("runtimeApps.enabled")}</Tag>
              ) : (
                <Tag>{t("runtimeApps.disabled")}</Tag>
              ),
          },
          { title: t("runtimeApps.provider"), dataIndex: "provider_name" },
          { title: t("runtimeApps.model"), dataIndex: "model" },
          {
            title: t("runtimeApps.allowedUsers"),
            dataIndex: "allowed_user_ids",
            render: (ids: number[]) =>
              ids.length ? ids.join(", ") : t("runtimeApps.allPermittedUsers"),
          },
          {
            title: "",
            width: 90,
            render: (_, row) => (
              <Button type="link" onClick={() => openEdit(row)}>
                {t("runtimeApps.edit")}
              </Button>
            ),
          },
        ]}
      />
      {!loading && apps === null ? (
        <Button onClick={() => void load()}>{t("common.retry")}</Button>
      ) : null}
      <Modal
        title={creating ? t("runtimeApps.add") : t("runtimeApps.edit")}
        open={isOpen}
        onCancel={() => {
          setCreating(false);
          setEditing(null);
        }}
        onOk={() => void saveRow()}
        okText={t("common.save")}
        confirmLoading={saving}
        destroyOnClose
      >
        <Form<RuntimeAppForm> form={form} layout="vertical">
          <Form.Item
            label={t("runtimeApps.appId")}
            name="app_id"
            extra={t("runtimeApps.appIdHint")}
            rules={[
              { required: true, message: t("runtimeApps.required") },
              {
                pattern: /^[a-z][a-z0-9_]{1,63}$/,
                message: t("runtimeApps.invalidAppId"),
              },
              {
                validator: (_, value: string) =>
                  creating && apps?.some((app) => app.app_id === value)
                    ? Promise.reject(new Error(t("runtimeApps.invalidAppId")))
                    : Promise.resolve(),
              },
            ]}
          >
            <Input disabled={!creating} />
          </Form.Item>
          <Form.Item
            label={t("runtimeApps.enabled")}
            name="enabled"
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <Form.Item
            label={t("runtimeApps.provider")}
            name="provider_name"
            rules={[{ required: true, message: t("runtimeApps.required") }]}
          >
            <Select
              options={chatProviders.map((provider) => ({
                value: provider.name,
                label: provider.name,
              }))}
              onChange={() => form.setFieldValue("model", undefined)}
            />
          </Form.Item>
          <Form.Item
            noStyle
            shouldUpdate={(before, after) =>
              before.provider_name !== after.provider_name
            }
          >
            {({ getFieldValue }) => {
              const provider = providerByName.get(
                getFieldValue("provider_name"),
              );
              const models = (provider?.models ?? []).filter(
                (model) =>
                  model.enabled &&
                  model.api_mode !== "responses" &&
                  !isEmbeddingModel(model) &&
                  !isRerankModel(model),
              );
              return (
                <Form.Item
                  label={t("runtimeApps.model")}
                  name="model"
                  rules={[
                    { required: true, message: t("runtimeApps.required") },
                  ]}
                >
                  <Select
                    options={models.map((model) => ({
                      value: model.id,
                      label: model.name || model.id,
                    }))}
                  />
                </Form.Item>
              );
            }}
          </Form.Item>
          <Form.Item
            label={t("runtimeApps.maxTokens")}
            name="max_tokens"
            rules={[{ required: true, message: t("runtimeApps.required") }]}
          >
            <InputNumber
              min={1}
              max={1048576}
              precision={0}
              style={{ width: "100%" }}
            />
          </Form.Item>
          <Form.Item
            label={t("runtimeApps.timeout")}
            name="timeout_ms"
            rules={[{ required: true, message: t("runtimeApps.required") }]}
          >
            <InputNumber
              min={1000}
              max={600000}
              precision={0}
              style={{ width: "100%" }}
            />
          </Form.Item>
          <Form.Item
            label={t("runtimeApps.allowedUsers")}
            name="allowed_user_ids"
            extra={t("runtimeApps.allowedUsersHint")}
            rules={[
              {
                validator: (_, value: string) => {
                  const parts = value?.trim()
                    ? value.split(",").map((item) => item.trim())
                    : [];
                  return parts.every(
                    (item) =>
                      /^\d+$/.test(item) &&
                      Number.isSafeInteger(Number(item)) &&
                      Number(item) > 0,
                  )
                    ? Promise.resolve()
                    : Promise.reject(new Error(t("runtimeApps.usersInvalid")));
                },
              },
            ]}
          >
            <Input />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
