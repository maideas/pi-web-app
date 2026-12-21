---
title: LaTeX Math Rendering Examples
description: Showcase of typical inline and display KaTeX math in Markdown.
tags:
  - latex
  - katex
  - math
---

# LaTeX Math Rendering Examples

## 1. Inline Math

Standard dollar delimiters: Euler's identity $e^{i\pi} + 1 = 0$, the quadratic formula $x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}$, and set notation $\{x \in \mathbb{R} \mid x^2 \le 4\}$.

Pandoc / LaTeX parenthesis delimiters also work: \(\alpha^2 + \beta^2 = \gamma^2\) and \(\forall \varepsilon > 0,\; \exists \delta > 0\).

Currency and code stay literal: a coffee costs $4.50 and a book costs $19.99, and inline code `$E = mc^2$` is untouched.

## 2. Display Equations

Fenced `$$` blocks:

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

Pandoc `\[ … \]` display blocks:

\[
\sum_{n=1}^{\infty} \frac{1}{n^s} = \prod_{p \text{ prime}} \frac{1}{1 - p^{-s}} \qquad (\operatorname{Re}(s) > 1)
\]

## 3. Limits, Derivatives, and Integrals

$$
f'(x) = \lim_{h \to 0} \frac{f(x + h) - f(x)}{h}
\qquad\qquad
\frac{\partial u}{\partial t} = \alpha \nabla^2 u
$$

$$
\oint_{\partial \Sigma} \mathbf{E} \cdot d\boldsymbol{\ell} = -\frac{d}{dt} \iint_{\Sigma} \mathbf{B} \cdot d\mathbf{A}
$$

## 4. Aligned Equations & Piecewise Functions

$$
\begin{aligned}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\
\nabla \cdot \mathbf{B} &= 0 \\
\nabla \times \mathbf{E} &= -\frac{\partial \mathbf{B}}{\partial t} \\
\nabla \times \mathbf{B} &= \mu_0 \mathbf{J} + \mu_0 \varepsilon_0 \frac{\partial \mathbf{E}}{\partial t}
\end{aligned}
$$

$$
\operatorname{ReLU}(x) = \begin{cases}
x & \text{if } x > 0 \\
0 & \text{if } x \le 0
\end{cases}
$$

## 5. Matrices & Linear Algebra

$$
A = \begin{pmatrix}
a_{11} & a_{12} & \cdots & a_{1n} \\
a_{21} & a_{22} & \cdots & a_{2n} \\
\vdots & \vdots & \ddots & \vdots \\
a_{m1} & a_{m2} & \cdots & a_{mn}
\end{pmatrix},
\qquad
\det(A - \lambda I) = 0
$$

## 6. Probability, Statistics & ML

$$
p(\theta \mid D) = \frac{p(D \mid \theta)\,p(\theta)}{p(D)},
\qquad
\mathcal{N}(x \mid \mu, \sigma^2) = \frac{1}{\sqrt{2\pi\sigma^2}} \exp\!\left(-\frac{(x - \mu)^2}{2\sigma^2}\right)
$$

$$
\operatorname{Attention}(Q, K, V) = \operatorname{softmax}\!\left(\frac{Q K^{\top}}{\sqrt{d_k}}\right) V
$$

## 7. Math in Tables, Lists, and Alerts

| Quantity | Formula | Complexity |
|:---------|:-------:|-----------:|
| Binary search | $T(n) = T(n/2) + O(1)$ | $O(\log n)$ |
| Merge sort | $T(n) = 2T(n/2) + O(n)$ | $O(n \log n)$ |
| Matrix multiply | $C_{ij} = \sum_{k=1}^n A_{ik} B_{kj}$ | $O(n^3)$ |

> [!TIP]
> Alerts render inline and display math too — e.g. Stirling's approximation:
> $$
> n! \sim \sqrt{2\pi n}\left(\frac{n}{e}\right)^n
> $$

## 8. Wide Equation (Horizontal Scroll)

$$
\sum_{k=0}^{n} \binom{n}{k} x^k y^{n-k}
= (x + y)^n
= x^n + n x^{n-1} y + \frac{n(n-1)}{2!} x^{n-2} y^2 + \frac{n(n-1)(n-2)}{3!} x^{n-3} y^3 + \cdots + n x y^{n-1} + y^n
$$
