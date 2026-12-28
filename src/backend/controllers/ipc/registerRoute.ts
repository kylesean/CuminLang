import { z } from 'zod';

import type { ApiDefinitions, ApiMap } from '@/common/api/api-def';
import { isUserCancellation } from '@/common/utils/cancellation';
import container from '@/backend/ioc/inversify.config';
import TYPES from '@/backend/ioc/types';
import { getMainLogger, resolveTraceId, runWithTrace } from '@/backend/infrastructure/logger';
import type RendererEvents from '@/backend/services/gateways/renderer/RendererEvents';
import type { TraceCarrier } from '@/common/log/simple-types';
import { describeAsrFailure, isNoSpeechError } from '@/common/utils/practice/asr-error';
import { isAppPageUrl, type RendererSecurityOptions } from '@/backend/infrastructure/system/RendererSecurityGuard';
import { registerIpcRoute } from './routeRegistry';

const logger = getMainLogger('ipc');

interface IpcEventWithFrame {
    senderFrame?: { url?: string } | null;
    sender?: { mainFrame?: unknown } | null;
}

let configuredOriginOptions: RendererSecurityOptions | null = null;

/**
 * 配置 IPC 路由的调用源守卫（生产环境由 `main.ts` 在注册控制器前注入）。
 *
 * 与渲染进程导航/开窗守卫形成双保险：即便未来引入了未拦截的外部页面或子帧，
 * 也无法通过 `ipcRenderer.invoke` 调用任何受控主进程能力。
 * 传 `null` 可恢复未配置态（供单元测试复位）。
 */
export function configureIpcOriginGuard(options: RendererSecurityOptions | null): void {
    configuredOriginOptions = options;
}

/**
 * 判断 IPC 事件是否来自受信任的应用主帧。
 *
 * 未配置来源守卫（例如独立单测环境）时默认放行；生产环境由 `main.ts` 注入应用页面来源约束。
 */
export function isTrustedIpcSender(event: unknown): boolean {
    if (!configuredOriginOptions) {
        return true;
    }
    const ipcEvent = event as IpcEventWithFrame | null | undefined;
    const frame = ipcEvent?.senderFrame ?? null;
    const mainFrame = ipcEvent?.sender?.mainFrame ?? null;
    const frameUrl = typeof frame?.url === 'string' ? frame.url : '';
    return Boolean(frame && frame === mainFrame && isAppPageUrl(frameUrl, configuredOriginOptions));
}

/**
 * 校验 IPC 事件的调用源，不可信时记录告警并抛出错误。
 *
 * 导出供 `ipcMain.on` 单向通道（如 `renderer-log.ts`）复用同一套主帧校验边界。
 */
export function assertTrustedIpcSender(path: string, event: unknown): void {
    if (isTrustedIpcSender(event)) {
        return;
    }
    const ipcEvent = event as IpcEventWithFrame | null | undefined;
    const frame = ipcEvent?.senderFrame ?? null;
    const mainFrame = ipcEvent?.sender?.mainFrame ?? null;
    const frameUrl = typeof frame?.url === 'string' ? frame.url : '';
    logger.warn('ipc request blocked from untrusted senderFrame', {
        path,
        hasFrame: Boolean(frame),
        isMainFrame: Boolean(frame && frame === mainFrame),
        url: frameUrl || '<missing>',
    });
    throw new Error(`拒绝来自不可信页面或子帧的 IPC 请求 (${path})`);
}

/**
 * 高频/敏感路径的日志策略：降为 debug，并按需跳过 param/result，避免噪音与密钥落盘。
 *
 * 导出供 routeContract 契约测试校验：这里出现的每个键都必须是真实注册的路由，
 * 键名拼写漂移会让静默策略失效、敏感数据重新落日志。
 */
export const QUIET_PATH_POLICIES: Partial<Record<string, { logParam: boolean; logResult: boolean }>> = {
    'watch-history/progress/update': { logParam: false, logResult: false },
    // 录音二进制走 IPC，param 里是整段音频字节，落日志只有噪音
    // 跟读评分同样携带整段音频字节
    'practice/score-shadowing': { logParam: false, logResult: true },
    'chat/transcribe-audio': { logParam: false, logResult: true },
    // 高频轮询状态路径降为 debug，避免刷屏同步落盘阻塞主线程
    'video-learning/clip-queue-status': { logParam: false, logResult: false },
    'video-learning/detect-clip-status': { logParam: false, logResult: false },
    // 桌面浮窗随播放高频同步当前句，降为 debug 且跳过大段句文落盘
    'desktop-lyrics/sync-state': { logParam: false, logResult: false },
    'dp-task/detail': { logParam: true, logResult: false },
    // 返回值里带手机访问令牌（lanUrls 的 ?t= 与裸 token），落日志等于把长期凭据写进磁盘
    'settings/mobile-access/detail': { logParam: true, logResult: false },
    'settings/mobile-access/regenerate-token': { logParam: true, logResult: false },
    // 代理 URL 可能携带 user:pass@ 认证凭据，入参与返回值均禁止落盘日志
    'settings/proxy/save': { logParam: false, logResult: false },
    'settings/proxy/detail': { logParam: true, logResult: false },
    // 返回值是解密后的云端凭据（OpenAI 兼容服务商密钥）；保存路径同样静默
    'settings/service-credentials/detail': { logParam: true, logResult: false },
    'settings/service-credentials/save': { logParam: false, logResult: false },
};

/**
 * 无参 IPC 路由注册选项。
 */
export interface RegisterVoidRouteOptions<K extends keyof ApiMap> {
    /** 可选入参校验架构。 */
    schema?: z.ZodType<ApiDefinitions[K]['params']>;
    /** 是否在异常时通过 RendererEvents.error 广播全局错误提示；前端已自行处理错误时传 false。默认 true。 */
    broadcastError?: boolean;
}

/**
 * 有参 IPC 路由注册选项；强制要求提供与路由契约匹配的 Zod 校验架构。
 */
export interface RegisterParameterizedRouteOptions<K extends keyof ApiMap> {
    /** 跨进程边界的入参 Zod 校验架构；校验失败时直接抛出显式错误。 */
    schema: z.ZodType<ApiDefinitions[K]['params']>;
    /** 是否在异常时通过 RendererEvents.error 广播全局错误提示；前端已自行处理错误时传 false。默认 true。 */
    broadcastError?: boolean;
}

/**
 * 使用可选 Zod 架构校验 IPC 入参。
 *
 * 契约外顶层字段直接报错而非依赖 zod 默认的 strip 行为：schema 漏写可选
 * 字段时，渲染端多传的内容会被静默丢弃，契约漂移无从察觉，与「尽早失败」
 * 约定相悖。顶层键比对即可覆盖该场景；嵌套对象的深漂移仍由各自 schema 约束。
 *
 * @param path API 路径，用于构建可读错误上下文。
 * @param param 渲染端传入的原始参数。
 * @param schema 入参 Zod 校验架构；无参路由允许省略。
 * @returns 校验通过后的强类型入参。
 */
function parseRouteParam<K extends keyof ApiMap>(
    path: K,
    param: unknown,
    schema: z.ZodType<ApiDefinitions[K]['params']> | undefined,
): ApiDefinitions[K]['params'] {
    if (!schema) {
        return undefined as ApiDefinitions[K]['params'];
    }
    const parsed = schema.safeParse(param);
    if (!parsed.success) {
        const detail = parsed.error.issues
            .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '<root>'}: ${issue.message}`)
            .join('; ');
        throw new Error(`IPC 请求参数校验失败 (${String(path)}): ${detail}`);
    }
    if (
        param && typeof param === 'object' && !Array.isArray(param)
        && parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
    ) {
        const parsedRecord = parsed.data as Record<string, unknown>;
        // 必须用 Object.hasOwn 而非 `in`：原型链属性（constructor/toString/__proto__）
        // 在 `in` 检查下会命中 Object.prototype，从而绕过未知字段拦截。
        const unknownKeys = Object.keys(param as Record<string, unknown>)
            .filter((key) => !Object.hasOwn(parsedRecord, key));
        if (unknownKeys.length > 0) {
            throw new Error(
                `IPC 请求参数包含未声明字段 (${String(path)}): ${unknownKeys.join(', ')}`
                + '（schema 漏写或渲染端多传，请核对契约）',
            );
        }
    }
    return parsed.data;
}

/**
 * 注册无参 IPC 路由并统一记录调用日志。
 *
 * @param path API 路径。
 * @param func 与路径匹配的无参处理函数。
 * @param options 可选路由配置。
 */
export default function registerRoute<K extends keyof ApiMap>(
    path: K,
    func: [ApiDefinitions[K]['params']] extends [void] ? () => Promise<ApiDefinitions[K]['return']> : never,
    options?: RegisterVoidRouteOptions<K>,
): void;
/**
 * 注册有参 IPC 路由，并在进入业务处理器前执行 Zod 运行时校验。
 *
 * 行为说明：
 * - renderer 提供合法 trace ID 时沿用，否则在 main 边界生成；
 * - 有参路由必须提供 schema，校验失败直接在 IPC 边界抛错，不静默回退；
 * - 普通路径在 info 级仅记录 path 与 durationMs，跳过 param/result 序列化开销；仅在 debug 级记录完整 param/result，统一日志出口负责脱敏与裁剪；
 * - 命中 QUIET_PATH_POLICIES 的高频/敏感路径降为 debug，并按策略跳过 param/result，避免噪音与密钥落盘；
 * - 异常统一记 error，并转发给渲染端事件总线。
 *
 * @param path API 路径。
 * @param func 与路径匹配的处理函数。
 * @param options 包含入参校验 schema 的路由配置。
 */
export default function registerRoute<K extends keyof ApiMap>(
    path: K,
    func: (params: ApiDefinitions[K]['params']) => Promise<ApiDefinitions[K]['return']>,
    options: RegisterParameterizedRouteOptions<K>,
): void;
export default function registerRoute<K extends keyof ApiMap>(
    path: K,
    func: (params: ApiDefinitions[K]['params']) => Promise<ApiDefinitions[K]['return']>,
    options?: { schema?: z.ZodType<ApiDefinitions[K]['params']>; broadcastError?: boolean },
): void {
    registerIpcRoute(path, Boolean(options?.schema), async (event, param: unknown, traceCarrier?: TraceCarrier) => {
        assertTrustedIpcSender(String(path), event);
        const traceId = resolveTraceId(traceCarrier?.traceId);
        return runWithTrace(traceId, async () => {
            const start = Date.now();
            const policy = QUIET_PATH_POLICIES[path];
            const pathText = String(path);
            const debugEnabled = logger.isLevelEnabled?.('debug') ?? false;

            if (policy) {
                // 生产 info 级高频轮询跳过调试对象分配；未实现 isLevelEnabled 的测试桩保持原 debug 调用契约。
                if (!logger.isLevelEnabled || debugEnabled) {
                    const requestData = policy.logParam === false
                        ? { path: pathText }
                        : { path: pathText, param };
                    logger.debug('ipc request started', requestData);
                }
            } else if (debugEnabled) {
                logger.info('ipc request started', { path: pathText, param });
            } else {
                logger.info('ipc request started', { path: pathText });
            }

            try {
                const validatedParam = parseRouteParam(path, param, options?.schema);
                const result = await func(validatedParam);
                const durationMs = Date.now() - start;
                if (policy) {
                    if (!logger.isLevelEnabled || debugEnabled) {
                        const responseData = policy.logResult === false
                            ? { path: pathText, durationMs }
                            : { path: pathText, durationMs, result };
                        logger.debug('ipc request completed', responseData);
                    }
                } else if (debugEnabled) {
                    logger.info('ipc request completed', { path: pathText, durationMs, result });
                } else {
                    logger.info('ipc request completed', { path: pathText, durationMs });
                }
                return result;
            } catch (error) {
                const errorData = {
                    path: String(path),
                    durationMs: Date.now() - start,
                    error,
                };
                if (isUserCancellation(error)) {
                    logger.warn('ipc request cancelled', errorData);
                } else if (isNoSpeechError(error instanceof Error ? error.message : String(error))) {
                    /*
                      「没识别出语音」是用户输入问题，不是系统故障：
                      - 不该走全局错误告警（那会变成第二个弹窗）；
                      - 调用方本来就负责在自己的交互上下文里给出提示。
                      这里只记 warn，不广播。
                    */
                    logger.warn('ipc request failed with no speech', errorData);
                } else {
                    logger.error('ipc request failed', errorData);
                    if (options?.broadcastError !== false) {
                        /*
                          广播给渲染端的错误必须是「人能读的一句话」。
                          这条通道会直接变成全局 toast，而底层异常常常是上千字符的
                          C++ stderr（parakeet 的 Segments (0) 就是典型）。原样广播
                          既会糊满屏幕，也会和调用方自己的 toast 重复弹两次。
                          日志里仍保留完整 error，排查不受影响。
                        */
                        const broadcast = error instanceof Error ? error : new Error(String(error));
                        const readable = describeAsrFailure(broadcast);
                        container
                            .get<RendererEvents>(TYPES.RendererEvents)
                            .error(new Error(readable));
                    }
                }
                throw error;
            }
        });
    });
}
