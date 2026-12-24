# ���ֶԻ�����Ƶ����̨һ�廯ʵʩ�������ݸ壩

> ���ĵ�����ƴ�ʵʩ��2026-12-24
>
> ���ͣ����
> ״̬�����ĵ� / �ھ��Ѷ���ʵ�ִ���
> ���º�ʵ��2026-12-24

> ״̬������˲ݸ塣���Ĳ�����ʵ��������Ҳ�����ⲿ��������ŵ�����ͨ����ŻḴ��Ϊ�ֿ��� `docs/capsule-conversation-implementation.md` ���ύ��
>
> �ھ�������ֻ�����û�Ҫ��ġ���Ի�����Ԥ����ͬһ����̨��������ԭ��Ʒ��Ƶ�򵼡�΢�̾���ں�������Ƶ�Ž��������������С�����/���á���ʵʩ�ż���δ�ڴ�����ⲿ�����к�ʵ�� API ��д�ɼ�����ʵ��

## 1. ���ߡ���Χ�벻��ʲô

### 1.1 �Ѻ�ʵ����

GitHub �����ȷ�� `zhuimeng2026-hub/Octop-electron` �� `develop` ��֧���ڣ���������ṩ��Զ�˻���Ϊ `3f956244`��ʵʩ��ʼǰ�Ա����ٴζ�ȡ���� `develop` head������ʵ�� SHA д��ʵʩ��¼������ǰ�ɼ��ύ��¼�У�`main` �ϲ��ύΪ `903725367f44290c6391ee3152ebfcce83cd149c`�����ܰ� `main` �ĺϲ� SHA ���� `develop` ��ǰͷ��

�Ѵ��ڡ��ɸ��õ�ְ��ֻ�����ڹ������ҵ����ļ�������������Ϊ�����������󣩣�

| ���� | �����ļ�/��� | ���ñ߽� |
|---|---|---|
| Electron ��Ƶ������ | `desktop/src/main/video/types.ts`��`job-store.ts`��`job-manager.ts`��`bridge-ipc.ts` | ������ҵ�־û���������ռ�á���������ͻָ��������¹��ܲ����ƿ�������Ȩ�޼�� |
| �ⲿӦ��/MCP | `desktop/src/main/external-apps/capsule-agent.ts`��`capsule-agent-llm.ts`��`capsule-cinema-client.ts`��`mcp-client.ts` | ���á��ȼƻ������û�ȷ�ϡ���ִ�С��ı߽磻������ģ��ֱ�ӵ��ø��ѹ��� |
| ������/�ֲ����� | `capsule-workspaces.ts`��`capsule-shots.ts`��`capsule-change-cards.ts`��`capsule-remake-project.ts` | ���� workspace �� shot ���֡�������Ͱ汾���룻����������ڱ������Ĺ��������� |
| IPC / preload | `desktop/src/main/video/bridge-ipc.ts`��`desktop/src/preload/video.ts`��`desktop/src/shared/ipc-contract.ts` | ������Լ���� typed channel������¶��������ִ�� |
| Dashboard API/UI | `dashboard/src/api/capsuleCinema.ts`��Capsule ��������`dashboard/src/locales/{zh,en}.json` | �������жԻ���塢Ԥ���׶Ρ���������汾�б��� i18n Լ�������������Ծ� `/api` �� preload bridge |
| �����ĵ�Լ�� | `docs/design/video-production-workbench/PRD.md`��`docs/design/desktop-video-bridge-contract.md`��`docs/capsule-edit-loop-2026-12-10.md` | �ĸ���Ʒ�׶����� canonical�����������ǵ���׶Σ�Ҳ���ı�����Ž� action/state/error contract |

### 1.2 Ŀ��

�û���һ������̨�������Ի���ȷ�����󡢷־��汾���ɱ��ͳ�Ƭ�����Ҳ�Ԥ���鿴���֡���ƷͼƬ���ο���Ƶ���̺ͷ־�/��Ƭ���û����Ե�ѡ��ͷ�����öԻ��ֲ��������ϳɡ�������ģ��ֻ������Լ����ͼ�ͼƻ���Electron ������ִ�а�����������ά��״̬����Ȩ�ͼƷѽ����

�������ɡ���Ʒͼע�롢�ο���Ƶ���̹���һ����Ŀ/�汾/������ģ�ͣ�ԭ�򵼺�΢�̾������Ϊ��ڻ��ػ����̣������滻����Ʒ�׶����ϸ�ӳ����� `docs/design/video-production-workbench/PRD.md ��2`����Ʒ���ز� �� Ӫ������ �� �־����� �� ����������������ĶԻ�״̬����ִ�б�����**����ȡ������������չ���ĸ� canonical �׶�**��

### 1.3 ��ȷ����

- ��ƾ�ն������������ HTTP/MCP �ֶΣ��ⲿ studio��rea-video��provider ��ʵ�� schema ��̽��������ֿ�ʵ��Ϊ׼��
- ����һ�� `reserveCapable`����ȴ��ڻ���Ⱦ�ȴ�ʱ�������ۼ�����Ԥ�������ʱ����
- ����ģ������з����ֱ��ִ�е� shell������·�������� MCP tool ����۸񣻲�����ģ���ƹ���������Ȩ��
- ���ѡ�ģ��Ԥ��������Ϊ��ʵ��ͼ������Ƶ������ͨ�ĳ�Ƭ��
- ��˳���޸� `octop-harness`��`octop-gateway`��`rea-video` ���ⲿ�����ⲿ����ȱ�ڼ�¼Ϊ�����

## 2. �û�������״̬��

### 2.1 ˫������̨

�����ǻỰ���������⡢����/��Ȩ��ִ�н�������������ǵ�ǰ�汾���زġ��־�����ͷԤ������Ƭ�Ͱ汾�Աȡ���ѡ�Ҳྵͷ��� `project/version/scene` �����Ĵ�����һ���Ի������ܽ�����Ȼ���Բ¾�ͷ��

����˳��̶�Ϊ��

1. �ռ�Ŀ�ꡢƽ̨/������ʱ������Ʒ�Ͳο��زģ�ȱ�ֶ�ʱ���ʡ�
2. ���ɷ־��ݰ����ɱ��ģ��/��ʵ�����û�ȷ�ϻ�Ҫ��ֲ��޸ġ�
3. �����汾�����ۣ����汾�Ͷ����г� provider��Ԥ�Ʒ��á����/���ѡ�δ֪��û���Ȩ��Ž��븶�Ѷ�����
4. ���ɻ򸴿̾�ͷ��չʾ��ͷ״̬���м�����
5. ��ϳ�Ƭ���û�ȷ�ϰ汾�󵼳����������øı���ȷ�ϰ汾��

״̬�����־û�״̬��Ӧ������ bridge contract ���룻����״̬���� contract ��ע�ᣩ��

```mermaid
stateDiagram-v2
    [*] --> collecting
    collecting --> storyboard_draft: �������
    storyboard_draft --> awaiting_confirmation: չʾ�־�
    awaiting_confirmation --> quoted: �û�����ִ��
    quoted --> awaiting_authorization: ��֪��������Ȩ
    quoted --> blocked_unknown_cost: δ֪�������޿�ִ������
    quoted --> executing: ȫ�������ȷ��
    awaiting_authorization --> executing: �û���ȷ��Ȩ�ұ�������Ч
    executing --> scene_review: ��ͷ�����Ԥ��
    scene_review --> quoted: �ֲ�����/�ϳ�/�����Ȼر���
    scene_review --> assembling: ��ͨ�����ۼ��
    executing --> reconciliation: �ⲿ���δ֪
    reconciliation --> scene_review: ����ȷ�ϳɹ�
    reconciliation --> quoted: ����ȷ��ʧ�ܲ�������
    assembling --> final_review: �ϳ����
    final_review --> exported: �û�����
    executing --> recoverable_failure: �ɻָ�ʧ��
    recoverable_failure --> executing: ����/������
```

### 2.2 ��ͼ����

ģ��ֻ����������½ṹ����ͼ��ʾ��Ϊ������״�����ǳ�ŵ���� API����

```ts
type CapsuleIntent =
  | { kind: "clarify"; questions: string[] }
  | { kind: "draft_storyboard"; brief: string; sourceAssetIds: string[] }
  | { kind: "edit_scene"; versionId: string; sceneId: string; patch: ScenePatch }
  | { kind: "quote"; versionId: string; action: "scene" | "assemble" | "export" }
  | { kind: "produce"; versionId: string; sceneIds: string[] }
  | { kind: "assemble"; versionId: string }
  | { kind: "export"; versionId: string; target: ExportTarget };
```

�����̱���� `kind`��ID��·�����ز����͡��������汾����Ȩ�ͱ����ٴ�У�飻�ܾ������ֶΡ�δ֪�����Ͳ��ڰ������ڵĹ��ߡ�ģ�Ͳ��÷��� `workspace_dir`��URL�������л� provider token��

## 3. �����̡�IPC��preload �� Dashboard ְ��

### 3.1 Electron ������

����һ��С�� `capsule-conversation` orchestration �㣨�����ļ���������Ŀ¼���ĺ�ȷ������ֻ����

- ��ģ���������Ϊ������ͼ��������ʵ����̽�����������ɿ�չʾ�ƻ���
- ά�� `projectId/versionId/conversationId/jobId` �����͵���Ŀ������
- ִ�а������ƻ����־�׼����produce��repair��reassemble��������
- ��ִ��ǰ����Ȩ�ͱ��۰󶨣���ִ���м�¼���ɵ����������ݵȼ���
- �� renderer ���Ϳɻָ��¼���������ӳ־û���¼�ؽ�״̬��

�����̲��óе�ҵ���İ����룬���ð�δ��֤���ⲿ��Ӧ���ɹ�������ֱ������ renderer ������û�/������ ID��

### 3.2 IPC �� preload

ֻ���� typed request/response/event��������С��״��

```ts
type CapsuleConversationRequest =
  | { op: "send_message"; conversationId: string; text: string; context?: SelectionContext }
  | { op: "confirm_plan"; planId: string; authorizationId?: string }
  | { op: "retry"; operationId: string }
  | { op: "cancel"; operationId: string }
  | { op: "export"; versionId: string; target: ExportTarget };

type CapsuleConversationEvent = {
  conversationId: string;
  projectId: string;
  versionId?: string;
  operationId?: string;
  state: string;
  payload: unknown;
  observedAt: string;
};
```

�ֶ����ձ�����ֿ����� `ipc-contract.ts` �������ʹ�����ϲ�����������ڶ���״̬��preload ֻ��¶����������ֻ�����ģ����ñ�¶ `ipcRenderer.send`������ URL fetch �� filesystem��

### 3.3 Dashboard

Dashboard ֻ�����֡����롢ѡ��Ԥ����״̬չʾ��

- ���Ự�����ʾ���塢�ƻ������ۡ���Ȩ�����Ⱥ�ʧ�ָܻ���ť��
- �Ҳ�Ԥ������ `versionId` ��ʾ�زġ��־�����ͷ��ѡ��ģ��/��ʵ��ǡ��ֲ�����ǰ��Աȡ���Ƭ�͵�����
- API wrapper / bridge adapter ͳһ���������룻�������ֱ�� fetch��������·����²�������
- �������İ�ͬ�� `zh` �� `en`��������ӵ�еĹ�����/��������ѭ���� i18n ����

## 4. MCP ���ⲿ�����ż�

### 4.1 produce_video

���ⲿ MCP ʵ���ṩ�ù��ߣ������̿���̽��ͨ�������䣺

```text
produce_video(
  requirements={"project_id":"p-1","version_id":"v-1","mode":"storyboard"},
  storyboard_only=true,
  storyboard_path="<validated workspace-relative path>"
)
```

`storyboard_only=true` ֻ��������/У��־�Ԥ����������ȷ��Ϊģ��� planning-only���������Ʋ�����ʵ��Ƭ����ʵִ�б����п���֤�� storyboard����������Ȩ���ɱ��󶨺ͽ���ļ�����ʵ�� schema ����������״��������̽�⵽�� schema Ϊ׼���ĵ�ֻ��¼ת����������������ֶΡ�

��ʵ��Ƭ�ǵڶ��ξ������󣬱����ٴξ�������/��Ȩ��������飻���ܰѵ�һ�η־��滮���ɱ�Ȼ��ѣ�

```text
produce_video(
  requirements={"project_id":"p-1","version_id":"v-1","mode":"render","authorized_operation_id":"op-1"},
  storyboard_only=false,
  storyboard_path="<validated workspace-relative path>"
)
```

��һ�η־��滮����Ҳ���ܼƷѣ�ֻ��̽�⵽��ȷ����������ڱ����м�¼Ϊ 0�����ܰ����·��ִ�С������ֶ�����������ʾ�������ձ�������ʵ MCP schema ��֤������ֱ���������й����Ѿ��������ǡ�

### 4.2 repair_scene / reassemble_workspace

�ֲ��������� `repair_scene` ʱ����� `workspace/version/scene`�����д���°汾���º�ѡ���������û���ȷ�ϰ汾���ϳɵ��� `reassemble_workspace` ʱ����У���������뾵ͷ����ͬһ workspace/version���� storyboard ���ز��嵥 hash һ�¡�

### 4.3 �־�ת������ʵ��Ʒ�ز�

- �־���ʽת������������ʽ���ɲ��ԡ��� schema/version �Ĵ�������ת��ǰ��ִ�б����ֶΡ�ʱ���ᡢ��ͷ ID���ز����ú�δ֪�ֶβ���У�顣
- ��ƷͼƬֻ������ʵ�ļ�/�ʲ� ID ���ϴ����ɶ������ͺ�����Ȩ��֤�����ע�롣ռλͼ���ı� URL��δ��֤��ģ������������Ϊ����ʹ����Ʒ�زġ���
- �ο���Ƶ���̱�����̽�� rea-video ����ʵ�����������ʽ���汾�͹��������ƣ�û������ʱֻ��չʾȱ�ڣ�������ģ����ð�临�̡�
- `rea-video` �Ĳ��/���ӱ����¼�������ʲ��������汾����� storyboard/�ز��嵥������ workspace��ʧ��ԭ��Ϳɻ��˵㣻�ⲿ���첻�ڱ��ֿ�ʵʩ��Χ����֪���η��ձ��뱣���������ż���`tools.py` �� `produce_video` �� `output_dir` ������δ���� `run_video.py`����˱������ⲿ����ֵ�ͺ�ʵ����ʵ�ʹ�����Ϊ׼�����ܰ������е� output_dir ��������λ�á�
- ��Ʒͼ����������ȷ�Ŀ�ֲ��죺���� `scripts/run_video.py` ���� `--user_reference_images` JSON �б����� MCP `produce_video` ��ǰû�иò������� `tools.py` δ͸����Octop �����ƹ� MCP ֱ������������ȷ��֧�֣������ڶ����� `capsule-cinema` �����ӿ�ѡ��������֤ģ��ʵ���յ�ͼƬ���ȷ��������������ڱ��ֿ�������̽������䡣

## 5. �汾���־û����ָ��벢��

### 5.1 �汾����

��Ŀ�������ɱ�� `version` ���գ�ÿ�η־��޸ġ��ֲ��������ϳɺͱ��۶������µ� operation/version reference��`confirmed`��`candidate`��`rendered`��`exported` ��������֡��κ��޸������ܾ�Ĭ�޸��ѵ����汾��

### 5.2 �־û�

�������а� owner/server ����� `VideoJobStore` Լ�����Ự��¼���鱣�浽��Ŀ���������ܱ���ϵͳĿ¼������λ�÷������й�����Լ���������ټ�¼��

`conversationId/projectId/versionId`��������Ϣ���ṹ����ͼ���ƻ���schema hash���������ա����ۿ��ա���Ȩ״̬���ݵȼ���operation ״̬���ⲿ job id�����·��/�ʲ� ID�������롢ʱ����͸��汾��

�ָ�ʱ���������һ���¼��Ͱ汾���� `preparing/downloading/rendering/saving` ���ж�״̬תΪ���пɻָ�ʧ�����壻δ֪�ⲿ�����Ϊ `unknown`��Ҫ���ѯ/�˹�ȷ�ϣ��������Զ����¸��ѡ�

### 5.3 ����

- ͬһ��Ŀͬһ�汾���һ����������/�ϳɲ�������ͬ��Ŀ�ɲ��������Է������� render slot/provider ���ơ�
- ͬһ�ݵȼ����Է���ԭ operation�����ظ� reserve/charge��
- cancel ֻ�ı䱾����ͼ���ⲿȡ���Ƿ�ɹ���������ʵ API ���֤����
- ˫��ȷ�ϡ������ָ������糬ʱ���ظ��¼��������ݵȵģ��¼�����Ż�汾��ȥ�ء�

## 6. �Ʒѡ���������Ȩ

���۱���� `projectId + versionId + operation fingerprint + provider capability snapshot + expiresAt`��չʾ������ܼƣ���������ѡ���֪�۸�δ֪�۸�Ͳ����á��û���Ȩ������ȷ���ð汾�Ͷ������ƻ��仯���زı仯�������仯�򱨼۹��ں�������±��ۡ�

ִ��ǰ���� reserve/charge �����ݵȼ���ִ�к�ֻ�ڵõ���ȷ�ɹ�����ȷʧ��ʱ���㡣���糬ʱ�����̱�����provider ����δ֪״̬��Ϊ `unknown`���Ȳ�ѯԭ operation����ѯ����ʱ�����˹�����/�ָ�����ֹ�ظ�����ȴ���ֻ���ڡ��Ƿ���������/���ޡ��жϣ�������ͬ����ʱ�����ۼ�����Ԥ�㡣

����������Զ�˻����Ѻ�ʵ `desktop/src/main/index.ts` �� `envForEntry` ���� `taskBudget` ʱ����ģ�ͣ����̬��ȷ���ø��ѹ��� adaptor�����е��� `reserveCapable` Ҳ�����ۼ�����Ԥ�㡣���� `TaskBudgetAck` ������Ϊ `taskId`��`maxCredits` �ַ����� `confirmed: true` ��ȷ�ϻ�ִ�������Ƶ�����ʱ�����ۼƶ�ȡ�������Щ��õ�����/����/�ⲿ�������ʽ�������֤���������������Ƹ��Ѷ˵��˿��á�

## 7. ��ʵ����̽����ģ��߽�

��������̨��ÿ��ִ��ǰ��Ҫ̽�⣺studio/rea-video �汾��MCP tool ���� schema��provider����������д�ԡ��زĴ����ԡ���Ⱦ runtime����¼/��Ȩ������������ȡ��/��ѯ������̽������ʱ�������Դ��չʾ���û���

ģ��·��ֻ�����ɹ̶� fixture �� storyboard-only Ԥ�������� UI���¼�����־�д� `simulation=true`����ʵ·���������ⲿ��Ӧ����������ҷǿա���ʽУ��ͨ�����汾 hash ƥ�䡣���ձ������ֱ�д��ģ��ͨ�����͡���ʵδ��֤/����֤�������ð�ǰ�������ɺ��ߡ�

## 8. ������Ƭ��ֹ�

�����ǵ� Luna ����Ч����Сʱ�ֹ��������ⲿ������졢ƾ֤���á��ŶӺ͵ȴ�����ȴ��ڲ���ͬ����ʱ����

| ��Ƭ | ��ʱ | �����߽� |
|---|---:|---|
| �״������ֶԻ� �� �־�Ԥ�� | 3�C5h | ��������������ͼ���汾�ݰ���storyboard-only��ģ��/��ʵ��ȷ��ע |
| ��Ƭ�Ʒ�����Ȩ | 6�C10h | ���۰󶨰汾���ݵȡ�δ֪������ظ�����Զ�� `taskBudget`/���� adaptor ����Ӱ�� |
| �ֲ�������ָ� | 4�C7h | ��ѡ��ͷ��repair/reassemble ���䡢�汾���롢�����ָ��Ͳ��� |
| ��Ʒͼ�븴�� | 6�C10h | ��Ʒ�ز���ʵע���ż�������̽�⡢rea-video ��⽻�� |
| ˫������ | 3�C6h | IPC/preload/dashboard/i18n��ģ������ʵ���������վ��� |
| �ϼ� | **22�C38h** | �����ⲿ�������͵ȴ� |

����˳���ȹ̶�����/״̬/������������̽�� �� �״�ģ��־� �� �����̰������ͳ־û� �� �Ʒ���Ȩ �� �ֲ�����/�ָ� �� ��Ʒ�ز�/���� �� ˫����ʵ�������κ���Ƭ�������ƹ�ǰһ��Ƭ�� contract��

## 9. ˫���ֹ������վ���

| ��ɫ | ���� | ������ |
|---|---|---|
| ��������� | Electron �����̡�IPC/preload��������/�־û���������ִ�С�provider/����̽�� | typed contract���¼���־���ָ�֤�ݡ���ƾ֤��ģ�� fixture |
| Զ��/����� | dashboard��API wrapper��i18n����ʵ MCP/rea-video/provider �������������� | schema/�汾/������������ʵ����·������ȷ������ǰ�˹���֤�� |

| ���� | ����֤�� |
|---|---|
| ���ֶԻ����־� | ���塢�汾��storyboard-only Ԥ����ģ��/��ʵ��ǩ��ȷ������������ִ�� |
| ��Ʒ�ز� | ��ʵ��Ʒ�ʲ������ò���׷�ݣ�ȱʧʱ��϶���ռλ�ɹ� |
| �ο���Ƶ���� | ����̽��ͨ����������� schema��workspace ���ӿɺ˶ԣ�������ʾ������ |
| �ֲ����� | ֻӰ���º�ѡ/�汾��������ָ����ظ�������ظ����� |
| ��Ƭ�ϳ� | ͬ�汾�ز�У�顢reassemble ����ǿ��ҿɲ��ţ�ʧ�ܿ�����/���� |
| �Ʒ� | �汾�󶨡���Ȩǰ���۷ѡ���ʱδ֪���ظ�����ѯ/����·������ |
| ���� | �û�ѡ�����ȷ�ϰ汾������·����������ȡ����Ϊ��ȷ |
| ��ȫ/i18n | preload ������ IPC/filesystem��zh/en key ���룻������д����־ |

## 10. ʧ�ܡ����˺ͷ�������

ʧ�ܷ������ٰ��������벻����������ȱʧ��schema ת��ʧ�ܡ��زĲ����á���Ȩ/����ʧ�ܡ��ⲿ job ʧ�ܡ���ʱδ֪������У��ʧ�ܡ��ָ���ͻ��ÿ�඼Ҫ���û���һ����������Ϣ��������������ԭ operation�����˵����汾���˹����˻򵼳����а汾��

����ǰ�������㣺

1. ��ʵ����̽�ⱨ����ʵ���ⲿ schema ��������δ��֤������������
2. ������/IPC/preload/dashboard ���ͼ��� focused tests ͨ���������ĵ��ݸ�׶β����в��ԡ�
3. ģ������ʵ���շֿ�����ʵ��Ʒ�زġ��ֲ��������ϳɡ��������ٸ��пɸ���֤�ݡ�
4. �Ʒ���Ȩ��δ֪�������ͨ��˫�������������糬ʱ���ظ��¼����������� reserveCapable ���ۼ�Ԥ�㡣
5. `taskBudget` ȱʧ�����̬���� adaptor ���û��ⲿ����δ����ʱ������������ȷΪ����������ʵ���Ѷ˵��ˡ���ֻ�ܷ���ģ��/�Ǹ��ѽ��档
6. ����ʵʩ״̬�������ս�����ⲿ������ʵ�� develop SHA �ѻ�д���������ơ�����ͨ������ͬ��Զ�ˡ�����֤�ݡ�

## 11. ʵʩ״̬���ݸ壩

| ��Ŀ | ״̬ |
|---|---|
| ����Χ�Ͳ���ʲô | �ھ��Ѷ���ʵ�ִ��� |
| ��Ի�/��Ԥ���״� | �ھ��Ѷ���ʵ�ִ��� |
| �����̰�������IPC/preload��״̬�� | �ھ��Ѷ���ʵ�ִ��� |
| �־�ת����֤����ʵ��Ʒ�ز��ż� | �ھ��Ѷ���ʵ�ִ��� |
| repair/reassemble �汾������ָ� | �ھ��Ѷ���ʵ�ִ��� |
| ����/��Ȩ/�ݵ�/δ֪���ظ� | �ھ��Ѷ���ʵ�ִ�������Զ���������� |
| rea-video ��⽻�� | �ھ��Ѷ���ʵ�ִ������ⲿ���� schema ����ʵ |
| ��ʵ�˵��� | δ��֤������������ʵ�� |


