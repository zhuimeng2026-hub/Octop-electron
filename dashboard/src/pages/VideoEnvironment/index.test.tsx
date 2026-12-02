import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const navigate = vi.fn();
const returnCb = vi.fn();
const readyCb = vi.fn();
const environmentStatus = {
  state: "ready",
  stage: null,
  progress: null,
  errorCode: null,
  requiresInstall: false,
  checkedAt: "2026-12-01T00:00:00Z",
};
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../layouts/PageShell", () => ({
  default: ({
    children,
    actions,
  }: {
    children: import("react").ReactNode;
    actions: import("react").ReactNode;
  }) => (
    <div>
      {actions}
      {children}
    </div>
  ),
}));
vi.mock("../../context/DesktopVideoJobsContext", () => ({
  useDesktopVideoJobs: () => ({
    environmentSupported: true,
    environmentStatus,
    checkEnvironment: vi.fn().mockResolvedValue(undefined),
    verifyEnvironment: vi.fn().mockResolvedValue(undefined),
    installEnvironment: vi.fn().mockResolvedValue(undefined),
  }),
}));
vi.mock("../../hooks/useDesktopMinimalMode", () => ({
  useDesktopMinimalMode: () => false,
}));
vi.mock("../../utils/copyText", () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

describe("Video environment return actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns to production without submitting a render", async () => {
    const { default: VideoEnvironmentPage } = await import("./index");
    render(<VideoEnvironmentPage onReturn={returnCb} />);

    await userEvent.click(
      screen.getByRole("button", {
        name: "videoEnvironment.returnToProduction",
      }),
    );
    expect(returnCb).toHaveBeenCalledOnce();
    expect(readyCb).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("uses the continue callback only for the wizard's generate action", async () => {
    const { default: VideoEnvironmentPage } = await import("./index");
    render(<VideoEnvironmentPage onReady={readyCb} />);

    await userEvent.click(
      screen.getByRole("button", {
        name: "videoEnvironment.returnAndGenerate",
      }),
    );
    expect(readyCb).toHaveBeenCalledOnce();
    expect(returnCb).not.toHaveBeenCalled();
  });
});
