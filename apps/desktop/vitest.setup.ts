/**
 * 桌面端单测的公共环境：src 下各个 __tests__ 目录里的用例都会先跑这里。
 *
 * Lexical 用 `InputEvent.getTargetRanges` 判断能不能把 Enter / 退格这类编辑交给浏览器的
 * `beforeinput` 去做。真实浏览器会派发 beforeinput，happy-dom 不会——留着这个能力，
 * 测试里按退格、Shift+Enter 就什么都不发生。去掉它，Lexical 走「在 keydown 命令里直接改」
 * 那条路：我们的按键处理器在两条路上是同一批命令、同一个优先级，测到的行为一致。
 */
const proto = globalThis.InputEvent?.prototype;
if (proto && 'getTargetRanges' in proto) Reflect.deleteProperty(proto, 'getTargetRanges');
