# T-008 R2 ���� UI ������������

> Ŀ�ģ�Ϊ���漫��ǲ���΢�̾絼�������̬�������� A������/�˺ţ��� B��������/ý���������ֹ�������ֻ����������һλ UI �����߶��������ǰ���ߣ���״�����Դ���Ϊ׼���᰸����д����ʵ��������

## ��״�˶������

2026-12-22 �˶� GitHub develop �� 7a2f65a9������������ origin/develop Ϊ׼��������ı��� develop �����ֹ������𲽡�

- ������ sidebarNav.tsx ���� nav.microDrama��΢�̾磩��routes/index.tsx ��ע�� /micro-drama �� /micro-drama/review������ֱ����ˡ�����������Ⱦ DesktopMinimalNav��ȱ��ڣ�useDesktopMinimalMode Ҳδ����������·����
- �� feature/t008-integration �漰����������A ��ҳ�桢B �������̺� docs/todo.md���ɼ��������г��豣���Ĳ��죬�ֱ� A��B �������գ�����Ѿɷ�֧���帲�ǵ� R2��������� feature/t008-r2-integration �ֿ�������
- ��Ϊ�ʼǱ� A4�CA8��̨ʽ�� B4�CB8 ������ docs/todo.md ִ�С�������һ�� C �Ự��������һ����������������û�п��лỰʱ�Ŷӣ������ԭ����

## ���췽ʽ���ɸ��ƣ�

```text
�㸺�� Octop-electron T-008 R2 C �顣�ȶ� docs/todo.md �� R2���˶�Զ�˷�֧�� docs/progress/T008-C.md �����¼�������� origin/develop �½������������� feature/t008-r2-desktop-ui��ֻ�� DesktopMinimalNav.tsx��useDesktopMinimalMode.ts������ͬ�����Ժ� C �����ļ������� nav.microDrama ����һ����ڣ������ /micro-drama�����и�·���� /micro-drama/review����ҳ����ѡ��̬������ԭĬ����ҳ�������������������԰���·�ɱ����̾�ҳ�桢�����������̡�ֻ�� dashboard ִ�� npx tsc -b����¼������ύ�����ļ����� PR �� develop ���󣬲��Զ��ϲ���
```

���鿪����

```powershell
git fetch origin
git worktree add ..\Octop-electron-t008-desktop-ui -b feature/t008-r2-desktop-ui origin/develop
Set-Location ..\Octop-electron-t008-desktop-ui
```

��Զ�˷�֧��ͬ���������������¼�Ѵ��ڣ��Ⱥ˶Ը����ˣ����ظ����졣�״�ֻ�� docs/progress/T008-C.md ��¼�豸������ SHA����֧�������˺ͽ׶Σ����͸÷�֧�ɼ��󿪹��������ͷ���������ֹͣ�ظ����죬��ǿ�ơ��׶ν��������ύ������������������һ����

## �ļ��߽��빲���ļ�����

���߿ɸģ�

- `dashboard/src/layouts/MainLayout/DesktopMinimalNav.tsx`
- `dashboard/src/layouts/MainLayout/DesktopMinimalNav.test.tsx`
- `dashboard/src/hooks/useDesktopMinimalMode.ts`
- `dashboard/src/hooks/useDesktopMinimalMode.test.tsx`
- `docs/progress/T008-C.md`��C ��ռ��

·�ɱ������԰���docs/todo.md ��ֻ����

�����ļ����˹����͵ȴ�������

| �ļ�/���� | ���� | ���߹��� |
|---|---|---|
| `dashboard/src/pages/MicroDrama/**`���� hooks��ҳ��ҵ���ֱ�Ӳ��� | A��`feature/t008-r2-content` | ���ģ���Ҫҵ�� label��״̬�� action ʱ�ȵ� A �ṩ�ȶ� key/props |
| `dashboard/src/utils/desktopBridge.ts` | A | ���ģ�ֻ�������й��� API������չ bridge ��Լ |
| `desktop/src/main/micro-drama/**`��main/preload��ý�����/���� | B��`feature/t008-r2-production` | ���ġ����ƹ� IPC |
| `desktop/src/shared/ipc-contract.ts` | B | ���ģ������������ B �ϲ����ɼ��������� |
| `dashboard/src/layouts/sidebarNav.tsx` | R2 ���������� owner | C ��ֹ�޸�|
| `dashboard/src/layouts/Sidebar.tsx`��`SidebarNavCustomizer.tsx`��`sidebarNavStorage*` | `feature/t008-integration` / �������� owner | C ��ֹ�޸ģ�ֻ�����Ѵ��ڵĵ������� |
| `dashboard/src/layouts/MainLayout/**` �з� `DesktopMinimalNav*` �ļ� | ������ owner | ���ģ�������ģ�����ͣ��ȡ����ȷ���� |

## C ��ʵʩ��Χ

�ڡ���ʼ�������н�΢�̾������Ƶ����֮�󡢱����زĿ�֮ǰ��ֻ��һ����ť��ʹ�����з���Ͳ�ͬ����Ƶ������ͼ�ꡣ������� /micro-drama������Ĭ����ҳ /local-video-wizard�����ҳ��ҵ�����̻������ӽ��롣ȱ�ټ���·�ɻ���ʱ��¼���߲��첢�� A ������

### ��ҳ�����������ض���

- `isDesktopMinimalPath` Ӧ������ҳ����Դ�⡢��Ƶ���߼�����΢�̾�·������ѯ����βб�ܰ�����·�ɹ淶������
- ��ǰ·����΢�̾���ҳʱ������ǲ����� `useDesktopMinimalLanding` �ٴ� replace ����ҳ��
- `useDesktopMinimalLanding` ��һ����������/ˢ����ؼ�飺���״ξ���ʱ����ǰ·����������·���� replace���ɹ���غ�Ӧ��ÿ�ε������ͨ��ҳ����ʱ�ٴ��ض���
- ��������Ӧ������ǰ·�����ڸ���ڵ��������жϣ���ȷ·���������ڻ���Ƕ�׵���ڣ�������༭����ˡ�������ҳȫ�������ɴ����
- action �в�Ӧ���� `aria-current="page"`��·����Ӧ�пɷ������ƺ�Ψһ `aria-current`��

## �������񣨱��ֲ����죩

| ˳�� | �����˺�ǰ������ | ���������� |
|---|---|---|
| D1 | C ���룬A �ͷ����԰����������������Ѵ�������һ�˸��� MainLayout�����򵼺������԰� | �����޸����������е������ص���������ı�·�ɡ���������̨�Ŷ̾���������Ƶ��������Դ�������زĹ�������Ƶ���߷���Ƶ��⡢������Ⱦ���޸�������ϵͳ�����Ż��������ⲿӦ�á��˺Ź̶��ײ�����֤С���ڿɹ����� |
| D2 | A �������ҳ�渺���˶�ռ MicroDrama������ D1 ���У����԰��� D1 ͳһ���� | ��ҳ�ṩ�½��������½�ϵ�С����������������Ŀ��ʾ���Ⱥ����״̬���ָ�����ǰ�˺��ϴα༭�ľ缯��׶Ρ� |
| D3 | D2 �� B �ӿ��ȶ�����ҳ�渺���˽��� | ��Ŀ�趨 �� �籾���� �� ��ɫ�볡�� �� �־���� �� ��Ƶ���� �� ����뵼���������Ŀ�����м�༭�� AI �Ի����Ҳ�Ԥ������ӳ��������Ŀ�������ݱ༭�����ǩ����ҳ���İ�ʹ��ǩ��ʧЧ���� R2 ������Ƭ����������ʵ�ʼ��ǩ��ͨ���󷽿ɽ����� |
| D4 | ������Ŀ���˺š��洢���ָ�Э��ȷ�Ϻ󵥶����� | ͳһ���ҵ���Ŀ���������ͻص�ԭ����������֤�л��˺��޴�������ǰ���ſ���ڡ� |

���к������ܾ�Ϊ�᰸��ģ�������ע�����ܴ���ʵ�ʲ����Ʒ�ƾ֤��

## �Ž�������

�Ž�ֻ����Сǰ�˼�飺`cd dashboard; npx tsc -b`���������ܲ��ԣ����������������齻רҵ��ִ�У����ĺ�ˣ���������ʵ��Ӧ�̣����ύα����

�����嵥��

- ������ܿ���Ψһ΢�̾���ڣ�ԭ�й�����Ϊ���䣬��������ˢ�¡����ӳ�ע��ʱ����֤����·������ͨ�������Ϊ���䡣
- �����������ʵ��΢�̾�ҳ��·�ɿɵ�����������ʱ���ᱻ�ض���� `/local-video-wizard`��
- Ĭ����ҳ���̾���ҳ�����ҳ����Դ�⡢��Ƶ�����ĸ���״̬��ȷ����ҳֻ����������ڡ�
- `DesktopMinimalNav.test.tsx` ������ڡ�`aria-current` �� action��`useDesktopMinimalMode.test.tsx` ��������·���� landing ���ض���
- ������ IPC �ֶΡ��� fake job/output/preview/deliver ���������δ��������������İ���
- �ر��Ķ��ļ�����ʵ������ʵ��·����typecheck ��������δ��֤�

## �����뼯��˳��

����ֻ����˶�����֧�����÷�֧�ύ���ɣ������� A/B ��֧��������·����key �� bridge ��Լ���ȶ���ֹͣ��չ����������֤�ĵ����޸�����¼�����㡣����ǰ�Ⱥ˶��� A/B ҵ���ļ��Ĳ��죻����˳��Ϊ B �� A �� �� UI �ߣ�ÿ���Ƚ��������Լ�ٺϲ������ٽ��� `feature/t008-r2-integration`����ͻ���ȱ��������� sidebar �� key/Ȩ�����壬�����ֻ�������ǣ��������дҵ����Լ��

