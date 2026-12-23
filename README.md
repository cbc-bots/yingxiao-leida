# 营销雷达

郑州三维行业竞争智能监测台 · V4.0 离线演示

**全部经营指标均为模拟数据。** 本项目用于交互原型展示，未接入运营商业务系统。地名和建筑用于空间定位，图中的收入、客户、流失、竞品活动和网络资源不代表任何企业或地区的实际情况。

[下载离线网页](https://raw.githubusercontent.com/cbc-bots/yingxiao-leida/main/index.html)（链接显示源码时请另存为 index.html），或下载本仓库 ZIP 后解压。在启用 WebGL 的桌面 Edge 或 Chrome 中打开 index.html，无需服务器、API 密钥或联网。

![营销潜力专题预览](potential.png)

## 试用

1. 在左上角选择小区、办公区或街道，再选一个专题。可搜索浅水湾、正商博雅广场或未来路街道。
2. 点击柱子查看详细数据。切换专题可以对比同一对象，点「指标说明」查看口径。左键平移，右键旋转或调整俯角，滚轮缩放。
3. 点「城市底图」恢复彩色地图。柱宽取决于建筑或片区面积，柱高和颜色表示当前专题数值。图例带 + 表示最高档封顶，详情保留原值。零值仅留极低的定位标记，缺少样本时不绘制柱子。

| 专题 | 主色 | 统计口径 |
|---|---|---|
| 市场份额 | 红 | 联通宽带账户数 / 三家模拟账户总数 |
| 用户密度 | 蓝 | 每公顷联通账户数，单体楼宇按占地面积计算 |
| 收入贡献 | 金 | 月收入及每户平均收入 |
| 用户流失 | 橙 | 月流失户数 / 月初联通账户数 |
| 营销潜力 | 绿 | 潜在客户与千兆可达户数的较小值乘模拟转化率，受空闲端口上限约束 |
| 竞品活动 | 紫 | 近 30 天模拟驻点和促销次数之和 |
| 网络资源 | 青 | 千兆可达账户数 / 三家模拟账户总数，同时显示端口余量 |

1,123 条住宅样本、5,100 条办公片区及楼栋样本、64 条街道记录。街道仅汇总参考点匹配到的住宅样本，按账户数重算比率，9 条街道无可用样本。商业用地用于近似办公区，归属可能有偏差。单栋与片区密度口径随占地面积显著变化。各层级独立设色，计量型指标以该层约第 95 百分位向上取整设置图例上限。

## 开发

- 使用 Node.js 20 以上版本执行 `node build.cjs`，将模板、Three.js、数据和脚本内嵌到 index.html。
- template.html 为界面，map.js 管理地图与相机，market.js 管理样本与柱状图，topics.js 根据样本编号生成可复现的演示指标。
- market.json 包含账户样本、建筑归属和街道映射。geometry.json 保存柱子位置与宽度，areas.json 为近似面积（平方米），均按样本顺序排列。
- 测试需要 playwright-core 和本机 Edge。安装后执行 `node test.cjs`，测试在断网模式下遍历 21 种专题与层级组合。可设置 BROWSER=chrome 使用 Chrome。
- 公开版请勿写入客户资料或真实经营数据。网页内嵌的所有数据可由访问者读取。

## 数据与许可

- 地图数据 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)，源自 [Geofabrik 河南提取](https://download.geofabrik.de/asia/china/henan/)。随仓库提供的地图及派生数据库按 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 许可。
- Zhang, Yecheng, Zhao, Huimin & Long, Ying (2025). [CMAB — The World's First National-Scale Multi-Attribute Building Dataset](https://doi.org/10.6084/m9.figshare.27992417), Figshare，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。[郑州数据镜像](https://huggingface.co/datasets/DannHiroaki/China-Building-Footprints-CMAB-Mirror)。经坐标转换、筛选、简化、重叠去除和住宅矩形化。地块、地址和楼高均可能有误差。个别地标采用示意模型，见[郑州市应急管理局公开资料](https://yjj.zhengzhou.gov.cn/xsqkx/8324151.jhtml)。
- map.json 依次为建筑、道路、区域和地点。覆盖郑州市区样本，非完整测绘成果。专题模式压低白模高度以改善可见性。
- Three.js r160 使用 [MIT 许可](LICENSE-three.txt)。
