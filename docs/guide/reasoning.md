# 给模型配置思考强度

先在模型编辑弹窗的「高级配置」里查看可用档位。内置推荐符合厂商接口时，直接到 Agent 设置给 Controller 和 Puppet 分别选档。两个角色可以共用一个模型，选择不同的强度。

## 编辑档位

输入档位名后按回车添加。拖动标签，或聚焦标签后按 Alt + 左右方向键调整顺序。点击标签即可删除。清空全部标签会保留空列表，点击「恢复预设」可重新使用内置推荐。

修改「模型 ID」并离开输入框后，Wayang 会先查找当前模型条目在本机保存的同型号配置，再尝试匹配推荐。改回原 ID 可以找回原设置。只改显示名称不会切换预设。

如果删除了 Agent 正在使用的模型或档位，打开 Agent 设置，重新选择红字提示的项目。Controller 配置失效会阻止发消息，Puppet 配置失效会阻止派发给它的任务。

## 什么时候需要填推理参数映射

查模型服务的 API 文档，找到控制思考的请求示例。先看字段名，再看允许的值和数据类型。下面的例子适用于 OpenAI 兼容接口，具体字段以你使用的服务为准。

**厂商接受 `reasoning_effort`，值就是档位名。** 例如支持 `low` 和 `high`，在没有特殊预设映射时，设置这两个档位即可。映射留空，选 `high` 时会发送 `{"reasoning_effort":"high"}`。

**厂商用布尔开关。** 如果接口要求 `enable_thinking`，设置 `disabled` 和 `enabled` 两档，把下面的完整 JSON 对象粘到「推理参数映射」。

```json
{
  "disabled": { "enable_thinking": false },
  "enabled": { "enable_thinking": true }
}
```

选择 `enabled` 时，请求里会多一个字段 `"enable_thinking": true`。布尔值不加引号。

**厂商用嵌套对象。** 如果文档要求 `thinking.type`，用下面的写法。

```json
{
  "disabled": { "thinking": { "type": "disabled" } },
  "enabled": { "thinking": { "type": "enabled" } }
}
```

外层的键必须与可选档位逐一对应。每个值都是选中该档后要合入请求的 JSON 对象。自定义映射会替换整份推荐映射，填入时请包含全部档位。留空可沿用内置映射。

## 为什么选了档位却没有生效

- 选用模型厂商默认时，Wayang 省略档位对应的请求字段。要明确关闭思考，请选厂商支持的关闭档位。
- 检查该 Agent 的「额外请求参数」。这里直接填写请求字段，例如 `{"enable_thinking":false}`。它对该角色的每次请求生效，优先级最高，可能覆盖上面选的档位。
- 映射和额外参数都不能覆盖 `model`、`messages`、`tools`、`tool_choice`、`stream`、`stream_options`。不要在这里填写 API Key。
