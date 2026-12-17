import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Select, Space, Typography } from "antd";
import { useTranslation } from "react-i18next";
import {
  browserProducts,
  isLocalLibraryAvailable,
  localLibrary,
  readBrowserLibrary,
  type LocalProduct,
} from "../api/localLibrary";
import type { StoryboardExportProduct } from "../api/reaVideo";

/**
 * Pick the product a commerce remake is built around.
 *
 * The studio needs real files: it reads the product photo to keep the product
 * recognizable in every shot. Only the desktop shell keeps those files on
 * disk, so in browser mode this stays hidden rather than offering a choice
 * that could not be rendered.
 */
export default function VideoProductPicker({
  value,
  onChange,
  disabled,
}: {
  /** The product already chosen, if any. */
  value?: StoryboardExportProduct | null;
  onChange: (product: StoryboardExportProduct | null) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [products, setProducts] = useState<LocalProduct[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const desktop = isLocalLibraryAvailable();

  useEffect(() => {
    let alive = true;
    if (!desktop) {
      // Browser mode keeps the assets in the tab session; they have no file
      // behind them, so there is nothing the studio could read.
      const snapshot = readBrowserLibrary();
      setProducts(browserProducts(snapshot.assets));
      return () => {
        alive = false;
      };
    }
    setLoading(true);
    localLibrary
      .listProducts()
      .then((items) => {
        if (alive) setProducts(items);
      })
      .catch(() => {
        if (alive) setError(t("videoProductPicker.loadFailed"));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [desktop, t]);

  const loadProduct = useCallback(
    async (productId: string) => {
      setSelectedId(productId);
      if (!productId) {
        onChange(null);
        return;
      }
      const product = products.find((item) => item.id === productId);
      if (!product) {
        onChange(null);
        return;
      }
      if (!desktop) {
        setError(t("videoProductPicker.desktopOnly"));
        onChange(null);
        return;
      }
      setLoading(true);
      setError("");
      try {
        const assets = await localLibrary.productAssets(productId);
        // The first readable image becomes the product anchor: the studio
        // binds reference index 0 to it.
        const paths: string[] = [];
        for (const asset of assets) {
          if (!asset.mediaType?.startsWith("image/")) continue;
          const path = await localLibrary.assetPath(asset.id);
          if (path) paths.push(path);
          if (paths.length >= 3) break;
        }
        if (!paths.length) {
          setError(t("videoProductPicker.noImage"));
          onChange(null);
          return;
        }
        onChange({
          name: product.name,
          selling_points: product.sellingPoints ?? [],
          images: paths,
        });
      } catch {
        setError(t("videoProductPicker.loadFailed"));
        onChange(null);
      } finally {
        setLoading(false);
      }
    },
    [desktop, onChange, products, t],
  );

  const options = useMemo(
    () =>
      products.map((product) => ({
        value: product.id,
        label: product.sellingPoints?.length
          ? `${product.name} · ${product.sellingPoints.slice(0, 2).join("、")}`
          : product.name,
      })),
    [products],
  );

  if (!desktop) return null;

  return (
    <Space direction="vertical" size={8} style={{ width: "100%" }}>
      <Typography.Text strong>{t("videoProductPicker.title")}</Typography.Text>
      <Select
        style={{ width: "100%" }}
        placeholder={t("videoProductPicker.placeholder")}
        value={selectedId || undefined}
        options={options}
        loading={loading}
        disabled={disabled}
        onChange={(id: string) => void loadProduct(id)}
        allowClear
        showSearch
        optionFilterProp="label"
      />
      {value && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("videoProductPicker.selected", {
            name: value.name,
            count: value.images.length,
          })}
        </Typography.Text>
      )}
      {error && <Alert type="warning" showIcon message={error} />}
    </Space>
  );
}
