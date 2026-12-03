# 潜在热点插件的工作台适配

本目录只提供 0.1.0 到 0.2.0 的代码差异和测试。基线为采集插件提交 370b22d，适配版本为 0adfda6。运行数据、实际画布与账号配置由各自安装保存。

在对应插件基线工作区先用 git apply --check --unidiff-zero 检查补丁，再用 git apply --unidiff-zero 应用。在插件工作区运行 python -m unittest discover -s agent-plugin/tests。更新后在工作台预览并重新登记同一插件，工具标识保持不变。
